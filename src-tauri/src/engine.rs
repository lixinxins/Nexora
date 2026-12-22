use crate::*;
use mysql::prelude::Queryable;
use postgres::{NoTls, SimpleQueryMessage as PgMsg};
use rusqlite::types::ValueRef;
use std::io::{BufRead, BufReader, BufWriter, Seek, Write};
use std::{path::PathBuf, time::Duration};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    My,
    Pg,
    Lite,
}
use Dialect::*;

pub enum Db {
    My(mysql::Conn),
    Pg(
        postgres::Client,
        Option<postgres_native_tls::MakeTlsConnector>,
    ),
    Lite(Connection),
}
#[derive(Default)]
pub struct Data {
    pub names: Vec<String>,
    pub rows: Vec<Value>,
    pub affected: u64,
    pub truncated: bool,
    pub outputs: Vec<Data>,
    pub spill: Option<BufWriter<std::fs::File>>,
    pub extra: usize,
    pub stream: bool,
}
impl Data {
    pub fn push(&mut self, row: Value, limit: usize) -> Result<()> {
        if self.rows.len() < limit {
            self.rows.push(row);
        } else if self.stream {
            if self.spill.is_none() {
                self.spill = Some(BufWriter::new(tempfile::tempfile()?));
            }
            let w = self.spill.as_mut().unwrap();
            serde_json::to_writer(&mut *w, &row)?;
            w.write_all(b"\n")?;
            self.extra += 1;
        } else {
            self.truncated = true;
        }
        Ok(())
    }
    pub fn reader(&mut self) -> Result<Option<BufReader<std::fs::File>>> {
        let Some(mut file) = self.spill.take() else {
            return Ok(None);
        };
        file.flush()?;
        let mut f = file.into_inner()?;
        f.rewind()?;
        Ok(Some(BufReader::new(f)))
    }
    pub fn each(mut self, mut f: impl FnMut(&Value) -> Result<()>) -> Result<()> {
        for row in &self.rows {
            f(row)?;
        }
        if let Some(reader) = self.reader()? {
            for line in reader.lines() {
                f(&serde_json::from_str(&line?)?)?;
            }
        }
        Ok(())
    }
    pub fn objects(&self) -> Vec<Value> {
        self.rows
            .iter()
            .map(|r| {
                Value::Object(
                    self.names
                        .iter()
                        .enumerate()
                        .map(|(n, k)| (k.clone(), r[n].clone()))
                        .collect(),
                )
            })
            .collect()
    }
    pub fn count(&self) -> Result<i64> {
        let v = &self.rows.first().context("未返回计数")?[0];
        Ok(if let Some(n) = v.as_i64() {
            n
        } else {
            v.as_str().context("计数无效")?.parse()?
        })
    }
}
pub fn empty_database(name: &str) -> Value {
    json!({"name":name,"tables":[],"views":[],"indexes":[],"triggers":[],"procedures":[],"functions":[],"charset":"UTF-8"})
}

pub fn connect(c: &Value, name: &str) -> Result<Db> {
    let engine_name = text(c, "engine");
    ensure!(
        !drivers::supported(engine_name),
        "{engine_name} 当前支持连接、浏览及命令查询，该操作请通过查询编辑器执行"
    );
    let host = required(c, "host")?;
    let user = text(c, "username");
    let password = text(c, "password");
    let port: u16 = c["port"].as_u64().unwrap_or_default().try_into()?;
    let ssl = &c["ssl"];
    let secure = ssl["enabled"] == true;
    let ca = text(ssl, "caPath");
    let insecure = ssl["rejectUnauthorized"] == false;
    let timeout = Duration::from_secs(
        c["preferences"]["connectTimeout"]
            .as_u64()
            .unwrap_or(30)
            .clamp(1, 600),
    );
    let keep = c["preferences"]["keepAlive"] != false;
    let tunnel = c["ssh"]["enabled"] == true;
    let port = if tunnel {
        remote::forward(c, timeout)?
    } else {
        port
    };
    let database = if name.is_empty() {
        text(c, "defaultDatabase")
    } else {
        name
    };
    match text(c, "engine") {
        "MySQL" | "MariaDB" | "TiDB" => {
            let mut opts = mysql::OptsBuilder::new()
                .ip_or_hostname(Some(if tunnel { "127.0.0.1" } else { host }))
                .tcp_port(port)
                .user(Some(user))
                .pass(Some(password))
                .prefer_socket(false)
                .db_name((!database.is_empty()).then_some(database))
                .tcp_keepalive_time_ms(keep.then_some(30000))
                .tcp_connect_timeout(Some(timeout));
            let mut archive = None;
            if secure {
                let identity = if !text(ssl, "certPath").is_empty()
                    || !text(ssl, "keyPath").is_empty()
                {
                    let cert =
                        openssl::x509::X509::from_pem(&std::fs::read(required(ssl, "certPath")?)?)?;
                    let key = openssl::pkey::PKey::private_key_from_pem(&std::fs::read(
                        required(ssl, "keyPath")?,
                    )?)?;
                    let pass = uuid::Uuid::new_v4().to_string();
                    let p12 = openssl::pkcs12::Pkcs12::builder()
                        .name("Nexora")
                        .pkey(&key)
                        .cert(&cert)
                        .build2(&pass)?;
                    let mut file = tempfile::NamedTempFile::new()?;
                    file.write_all(&p12.to_der()?)?;
                    let id = mysql::ClientIdentity::new(file.path().to_owned()).with_password(pass);
                    archive = Some(file);
                    Some(id)
                } else {
                    None
                };
                opts = opts.ssl_opts(
                    mysql::SslOpts::default()
                        .with_client_identity(identity)
                        .with_root_cert_path((!ca.is_empty()).then(|| PathBuf::from(ca)))
                        .with_danger_skip_domain_validation(insecure)
                        .with_danger_accept_invalid_certs(insecure),
                );
            }
            let conn = mysql::Conn::new(opts)?;
            drop(archive);
            Ok(Db::My(conn))
        }
        "PostgreSQL" | "人大金仓" => {
            let mut opts = postgres::Config::new();
            opts.keepalives(keep)
                .host(host)
                .port(port)
                .user(user)
                .password(password)
                .connect_timeout(timeout)
                .dbname(if database.is_empty() {
                    "postgres"
                } else {
                    database
                });
            if tunnel {
                opts.hostaddr(std::net::Ipv4Addr::LOCALHOST.into());
            }
            let (client, connector) = if secure {
                let mut tls = native_tls::TlsConnector::builder();
                if !ca.is_empty() {
                    tls.add_root_certificate(native_tls::Certificate::from_pem(&std::fs::read(
                        ca,
                    )?)?);
                }
                if !text(ssl, "certPath").is_empty() || !text(ssl, "keyPath").is_empty() {
                    tls.identity(native_tls::Identity::from_pkcs8(
                        &std::fs::read(required(ssl, "certPath")?)?,
                        &std::fs::read(required(ssl, "keyPath")?)?,
                    )?);
                }
                tls.danger_accept_invalid_certs(insecure)
                    .danger_accept_invalid_hostnames(insecure);
                let tls = postgres_native_tls::MakeTlsConnector::new(tls.build()?);
                let client = opts
                    .ssl_mode(postgres::config::SslMode::Require)
                    .connect(tls.clone())?;
                (client, Some(tls))
            } else {
                (
                    opts.ssl_mode(postgres::config::SslMode::Disable)
                        .connect(NoTls)?,
                    None,
                )
            };
            Ok(Db::Pg(client, connector))
        }
        "SQLite" => {
            let db = if host == ":memory:" {
                // 保留主连接作为内存库的生命周期锚点，每个标签页使用自己的事务连接。
                if let Some(key) = c["id"].as_i64() {
                    use rusqlite::OpenFlags;
                    Connection::open_with_flags(
                        format!("file:nexora-{key}?mode=memory&cache=shared"),
                        OpenFlags::SQLITE_OPEN_READ_WRITE
                            | OpenFlags::SQLITE_OPEN_CREATE
                            | OpenFlags::SQLITE_OPEN_URI,
                    )?
                } else {
                    Connection::open_in_memory()?
                }
            } else {
                let path = std::fs::canonicalize(host)?;
                let file = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                ensure!(
                    !file.eq_ignore_ascii_case("nexora.sqlite"),
                    "不能将应用配置库作为业务数据库"
                );
                let db =
                    Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
                // 配置库即便被重命名，也不能从查询编辑器作为业务数据打开。
                let config: bool = db.query_row(
                    "SELECT count(*)=3 FROM sqlite_schema WHERE type='table'
                     AND name IN ('saved_connections','connection_groups','workspace_query_runs')",
                    [],
                    |r| r.get(0),
                )?;
                ensure!(!config, "不能将应用配置库作为业务数据库");
                db
            };
            db.busy_timeout(timeout)?;
            db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
            Ok(Db::Lite(db))
        }
        other => bail!("暂未接入 {other} 驱动"),
    }
}

fn bytes(b: &[u8]) -> Value {
    match std::str::from_utf8(b) {
        Ok(s) => json!(s),
        Err(_) => binary(b),
    }
}
pub fn binary(b: &[u8]) -> Value {
    use base64::Engine;
    json!({"base64":base64::engine::general_purpose::STANDARD.encode(b),"size":b.len()})
}

impl Dialect {
    pub fn new_table_name<'a>(self, input: &'a Value, key: &str) -> Result<&'a str> {
        let name = required(input, key)?;
        match self {
            My => {
                ensure!(name.chars().count() <= 64, "表名不能超过 64 个字符");
                ensure!(!name.ends_with(' '), "表名不能以空格结尾");
            }
            Pg => ensure!(name.len() <= 63, "PostgreSQL 表名不能超过 63 个 UTF-8 字节"),
            Lite => ensure!(
                !name
                    .get(..7)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("sqlite_")),
                "SQLite 保留了以 sqlite_ 开头的表名"
            ),
        }
        Ok(name)
    }

    pub fn ident(self, s: &str) -> String {
        let q = if self == My { '\x60' } else { '"' };
        format!("{q}{}{q}", s.replace(q, &format!("{q}{q}")))
    }
    pub fn table(self, i: &Value) -> Result<String> {
        let name = self.ident(required(i, "tableName")?);
        Ok(if self == Pg {
            format!(
                "{}.{}",
                self.ident(i["schemaName"].as_str().unwrap_or("public")),
                name
            )
        } else {
            name
        })
    }
    pub fn lit(self, v: &Value) -> Result<String> {
        Ok(match v {
            Value::Null => "NULL".to_owned(),
            Value::Bool(_) | Value::Number(_) => v.to_string(),
            Value::String(s) => {
                ensure!(!s.contains('\0'), "字符串包含空字符");
                match self {
                    My => format!(
                        "CONVERT(X'{}' USING utf8mb4)",
                        s.as_bytes()
                            .iter()
                            .map(|b| format!("{b:02x}"))
                            .collect::<String>()
                    ),
                    Pg => format!("E'{}'", s.replace('\\', "\\\\").replace('\'', "''")),
                    Lite => format!("'{}'", s.replace('\'', "''")),
                }
            }
            Value::Object(m) if m.len() == 2 && v["base64"].is_string() && v["size"].is_u64() => {
                use base64::Engine;
                let data = base64::engine::general_purpose::STANDARD
                    .decode(v["base64"].as_str().unwrap_or_default())?;
                ensure!(v["size"] == data.len(), "二进制字段长度不一致");
                let hex = data.iter().map(|b| format!("{b:02x}")).collect::<String>();
                if self == Pg {
                    format!("decode('{hex}','hex')")
                } else {
                    format!("X'{hex}'")
                }
            }
            _ => bail!("请使用普通文本、数字或有效的二进制字段"),
        })
    }
}
impl Db {
    pub fn kind(&self) -> Dialect {
        match self {
            Self::My(_) => My,
            Self::Pg(..) => Pg,
            Self::Lite(_) => Lite,
        }
    }
    pub fn exec(&mut self, sql: &str, limit: usize) -> Result<Data> {
        self.read(sql, limit, false)
    }
    pub fn stream(&mut self, sql: &str, limit: usize) -> Result<Data> {
        self.scan(sql, limit, None)
    }
    pub fn visit(
        &mut self,
        sql: &str,
        consume: &mut dyn FnMut(&Value) -> Result<()>,
    ) -> Result<()> {
        self.scan(sql, 0, Some(consume)).map(|_| ())
    }
    fn scan(
        &mut self,
        sql: &str,
        limit: usize,
        mut sink: Option<&mut dyn FnMut(&Value) -> Result<()>>,
    ) -> Result<Data> {
        // 使用服务端游标分段读取 PostgreSQL 普通查询，保留锁定查询和非 SELECT 的原执行语义。
        let start = sql.trim_start();
        if let Db::Pg(client, _) = self {
            if start
                .get(..6)
                .is_some_and(|w| w.eq_ignore_ascii_case("SELECT"))
                && !regex::Regex::new(r"(?i)\b(for\s+(no\s+key\s+|key\s+)?(update|share)|into)\b")?
                    .is_match(start)
            {
                let cursor = format!("nx_{}", uuid::Uuid::new_v4().simple());
                client.batch_execute(&format!(
                    "DECLARE {cursor} NO SCROLL CURSOR WITH HOLD FOR {sql}"
                ))?;
                let result = (|| -> Result<Data> {
                    let mut out = Data {
                        stream: true,
                        ..Default::default()
                    };
                    loop {
                        let mut n = 0;
                        for part in
                            client.simple_query(&format!("FETCH FORWARD 1024 FROM {cursor}"))?
                        {
                            match part {
                                PgMsg::RowDescription(cols) if out.names.is_empty() => {
                                    out.names = cols.iter().map(|c| c.name().to_owned()).collect()
                                }
                                PgMsg::Row(row) => {
                                    n += 1;
                                    let value = Value::Array(
                                        (0..row.len()).map(|k| json!(row.get(k))).collect(),
                                    );
                                    if let Some(f) = sink.as_mut() {
                                        f(&value)?;
                                    } else {
                                        out.push(value, limit)?;
                                    }
                                }
                                _ => (),
                            }
                        }
                        if n < 1024 {
                            break;
                        }
                    }
                    Ok(out)
                })();
                let closed = client.batch_execute(&format!("CLOSE {cursor}"));
                let data = result?;
                closed?;
                return Ok(data);
            }
        }
        self.read_rows(sql, limit, true, sink)
    }
    fn read(&mut self, sql: &str, limit: usize, stream: bool) -> Result<Data> {
        self.read_rows(sql, limit, stream, None)
    }
    fn read_rows(
        &mut self,
        sql: &str,
        limit: usize,
        stream: bool,
        mut sink: Option<&mut dyn FnMut(&Value) -> Result<()>>,
    ) -> Result<Data> {
        let mut out = Data {
            stream,
            ..Default::default()
        };
        match self {
            Db::Lite(db) => {
                let mut stmt = db.prepare(sql)?;
                out.names = stmt.column_names().into_iter().map(String::from).collect();
                if out.names.is_empty() {
                    out.affected = stmt.execute([])? as u64;
                } else {
                    let mut rows = stmt.query([])?;
                    while let Some(row) = rows.next()? {
                        let mut fields = vec![];
                        for n in 0..out.names.len() {
                            fields.push(match row.get_ref(n)? {
                                ValueRef::Null => Value::Null,
                                ValueRef::Integer(v) if v.unsigned_abs() > 9007199254740991 => {
                                    json!(v.to_string())
                                }
                                ValueRef::Integer(v) => json!(v),
                                ValueRef::Real(v) => json!(v),
                                ValueRef::Text(v) => bytes(v),
                                ValueRef::Blob(v) => binary(v),
                            });
                        }
                        if let Some(f) = sink.as_mut() {
                            f(&Value::Array(fields))?;
                        } else {
                            out.push(Value::Array(fields), limit)?;
                        }
                        if out.truncated {
                            break;
                        }
                    }
                }
            }
            Db::My(db) => {
                let mut rows = db.query_iter(sql)?;
                let mut first = true;
                while let Some(mut set) = rows.iter() {
                    let mut data = Data {
                        stream,
                        ..Default::default()
                    };
                    data.names = set
                        .columns()
                        .as_ref()
                        .iter()
                        .map(|c| c.name_str().into_owned())
                        .collect();
                    data.affected = set.affected_rows();
                    for row in &mut set {
                        let fields = row?
                            .unwrap()
                            .into_iter()
                            .map(|v| match v {
                                mysql::Value::NULL => Value::Null,
                                mysql::Value::Bytes(b) => bytes(&b),
                                v @ (mysql::Value::Date(..) | mysql::Value::Time(..)) => {
                                    json!(v.as_sql(false).trim_matches('\''))
                                }
                                other => json!(other.as_sql(false)),
                            })
                            .collect();
                        if let Some(f) = sink.as_mut() {
                            f(&Value::Array(fields))?;
                        } else {
                            data.push(Value::Array(fields), limit)?;
                        }
                    }
                    if first {
                        out = data;
                        first = false;
                    } else if !data.names.is_empty() {
                        out.outputs.push(data);
                    } else {
                        out.affected += data.affected;
                    }
                }
            }
            Db::Pg(db, _) => {
                for part in db.simple_query(sql).map_err(|e| {
                    anyhow::anyhow!(
                        "{}",
                        e.as_db_error()
                            .map(|d| d.message().to_string())
                            .unwrap_or_else(|| e.to_string())
                    )
                })? {
                    match part {
                        PgMsg::RowDescription(cols) => {
                            out.names = cols.iter().map(|c| c.name().to_owned()).collect()
                        }
                        PgMsg::Row(row) => {
                            let value =
                                Value::Array((0..row.len()).map(|n| json!(row.get(n))).collect());
                            if let Some(f) = sink.as_mut() {
                                f(&value)?;
                            } else {
                                out.push(value, limit)?;
                            }
                        }
                        PgMsg::CommandComplete(n) => out.affected = n,
                        _ => (),
                    }
                }
            }
        }
        Ok(out)
    }
    pub fn command(&mut self, sql: &str) -> Result<()> {
        self.exec(sql, 0)?;
        Ok(())
    }
    pub fn names(&mut self) -> Result<Vec<String>> {
        let sql = match self.kind() {
            Lite => return Ok(vec!["main".into()]),
            My => "SHOW DATABASES",
            Pg => {
                "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND has_database_privilege(datname,'CONNECT') ORDER BY datname"
            }
        };
        Ok(self
            .exec(sql, 10000)?
            .rows
            .iter()
            .filter_map(|r| r[0].as_str().map(String::from))
            .collect())
    }
}

pub fn open(state: &Backend, i: &Value, test: bool) -> Result<Value> {
    let key = i["connectionId"].as_i64().or(i["id"].as_i64());
    let mut c = match key {
        Some(k) => connections::credentials(state, k, if test { Some(i) } else { None })?,
        None => i.clone(),
    };
    c["preferences"] = state.options(key.unwrap_or(0))?;
    // 重新打开连接时丢弃旧的复用连接，确保使用最新凭据
    if !test {
        if let Some(k) = key {
            let prefix = format!("{k}/");
            lock(&state.shared)?.retain(|cache, _| !cache.starts_with(&prefix));
        }
    }
    let mut names = vec![];
    match text(&c, "engine") {
        "SSH" => {
            remote::login(&c)?;
        }
        "RDP" => {
            return crate::rdp::probe(&c);
        }
        engine if drivers::supported(engine) => {
            let mut driver = drivers::Driver::new(c.clone())?;
            names = driver.names()?;
            if !test {
                lock(&state.drivers)?
                    .insert(key.context("缺少连接标识")?, Arc::new(Mutex::new(driver)));
            }
        }
        _ => {
            let mut client = connect(&c, "")?;
            names = client.names()?;
            if !test && matches!(client, Db::Lite(_)) {
                let key = key.context("缺少连接标识")?;
                lock(&state.local)?.insert(key, Arc::new(Mutex::new(client)));
            }
        }
    }
    if !test {
        lock(&state.open)?.insert(key.context("缺少连接标识")?, names.clone());
    }
    Ok(
        json!({"success":true,"databases":names,"message":if c["engine"]=="RDP" {"远程桌面端口可达，未验证登录凭据"}else{"连接成功"}}),
    )
}
