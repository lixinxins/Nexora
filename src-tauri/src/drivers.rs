// 独立驱动不借用 MySQL/SQLite 方言。只有具备行定位和事务语义的驱动可走表编辑通道。
use crate::*;
use engine::Data;
use mongodb::{
    bson::{Document, doc},
    sync::Client as Mongo,
};
use std::time::{Duration, Instant};
use tokio_util::compat::TokioAsyncWriteCompatExt;

pub fn supported(name: &str) -> bool {
    matches!(
        name,
        "DuckDB" | "SQL Server" | "ClickHouse" | "Redis" | "MongoDB" | "达梦"
    )
}
pub struct Driver {
    cfg: Value,
    duck: Option<duckdb::Connection>,
    mongo: Option<Mongo>,
    timeout: Duration,
}
fn quote(v: &str) -> String {
    format!("\"{}\"", v.replace('"', "\"\""))
}
fn scalar(v: &Value) -> String {
    v.as_str()
        .map(String::from)
        .unwrap_or_else(|| v.to_string())
}
fn values(names: &[&str], rows: Vec<Value>) -> Data {
    Data {
        names: names.iter().map(|v| v.to_string()).collect(),
        rows,
        ..Default::default()
    }
}
fn strings(data: Data) -> Result<Vec<String>> {
    data.rows
        .into_iter()
        .map(|r| r[0].as_str().map(str::to_owned).context("无效的对象名称"))
        .collect()
}
impl Driver {
    pub fn new(cfg: Value) -> Result<Self> {
        let timeout = Duration::from_secs(
            cfg["preferences"]["connectTimeout"]
                .as_u64()
                .unwrap_or(30)
                .clamp(1, 600),
        );
        let mut d = Self {
            cfg,
            duck: None,
            mongo: None,
            timeout,
        };
        let c = &d.cfg;
        let host = required(c, "host")?;
        let tls = c["ssl"]["enabled"] == true;
        if tls && !matches!(d.kind(), "ClickHouse" | "MongoDB") {
            ensure!(
                ["caPath", "certPath", "keyPath"]
                    .iter()
                    .all(|k| text(&c["ssl"], k).is_empty()),
                "此驱动暂不支持自定义证书，请勿移除必要的安全设置"
            );
        }
        match d.kind() {
            "DuckDB" => {
                let db = if host == ":memory:" {
                    duckdb::Connection::open_in_memory()?
                } else {
                    let path = std::fs::canonicalize(host)?;
                    ensure!(
                        !path
                            .file_name()
                            .unwrap_or_default()
                            .eq_ignore_ascii_case("nexora.sqlite"),
                        "禁止打开应用配置库"
                    );
                    duckdb::Connection::open(path)?
                };
                d.duck = Some(db);
            }
            "MongoDB" => {
                use mongodb::options::{ClientOptions, Credential, ServerAddress, Tls, TlsOptions};
                ensure!(
                    c["ssh"]["enabled"] != true,
                    "MongoDB 多连接池需要独立的 SSH 转发端口"
                );
                let mut opts = ClientOptions::default();
                opts.hosts = vec![ServerAddress::Tcp {
                    host: host.to_owned(),
                    port: Some(d.port()?),
                }];
                opts.connect_timeout = Some(timeout);
                opts.server_selection_timeout = Some(timeout);
                if !text(c, "username").is_empty() {
                    opts.credential = Some(
                        Credential::builder()
                            .username(text(c, "username").to_string())
                            .password(text(c, "password").to_string())
                            .source("admin".to_string())
                            .build(),
                    );
                }
                if tls {
                    let mut settings = TlsOptions::default();
                    let ssl = &c["ssl"];
                    if !text(ssl, "caPath").is_empty() {
                        settings.ca_file_path = Some(text(ssl, "caPath").into());
                    }
                    ensure!(
                        text(ssl, "keyPath").is_empty(),
                        "MongoDB 请将证书和密钥合并为一个 PEM 文件"
                    );
                    if !text(ssl, "certPath").is_empty() {
                        settings.cert_key_file_path = Some(text(ssl, "certPath").into());
                    }
                    opts.tls = Some(Tls::Enabled(settings));
                }
                d.mongo = Some(Mongo::with_options(opts)?);
            }
            "达梦" => ensure!(!tls, "达梦适配器无法验证指定 TLS 配置，已停止连接"),
            _ => (),
        }
        Ok(d)
    }
    fn kind(&self) -> &str {
        text(&self.cfg, "engine")
    }
    fn port(&self) -> Result<u16> {
        Ok(self.cfg["port"].as_u64().context("缺少端口")?.try_into()?)
    }
    fn endpoint(&self) -> Result<(String, u16)> {
        if self.cfg["ssh"]["enabled"] == true {
            Ok((
                "127.0.0.1".into(),
                remote::forward(&self.cfg, self.timeout)?,
            ))
        } else {
            Ok((required(&self.cfg, "host")?.into(), self.port()?))
        }
    }
    fn redis(&self, name: &str) -> Result<redis::Connection> {
        let (host, port) = self.endpoint()?;
        let addr = if self.cfg["ssl"]["enabled"] == true {
            redis::ConnectionAddr::TcpTls {
                host,
                port,
                insecure: false,
                tls_params: None,
            }
        } else {
            redis::ConnectionAddr::Tcp(host, port)
        };
        let field = |k| {
            self.cfg[k]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(String::from)
        };
        let mut info = redis::RedisConnectionInfo::default();
        info.db = name.parse::<i64>()?;
        info.username = field("username");
        info.password = field("password");
        let client = redis::Client::open(redis::ConnectionInfo { addr, redis: info })?;
        let conn = client.get_connection_with_timeout(self.timeout)?;
        conn.set_read_timeout(Some(self.timeout))?;
        conn.set_write_timeout(Some(self.timeout))?;
        Ok(conn)
    }
    pub fn names(&mut self) -> Result<Vec<String>> {
        let name = text(&self.cfg, "defaultDatabase").to_owned();
        match self.kind(){
            "MongoDB"=>Ok(self.mongo.as_ref().context("未连接")?.list_database_names().run()?),
            "Redis"=>{
                let mut conn=self.redis(if name.is_empty(){"0"}else{&name})?;
                redis::cmd("PING").query::<String>(&mut conn)?;
                let config=redis::cmd("CONFIG").arg("GET").arg("databases").query::<Vec<String>>(&mut conn);
                let count=config.ok().and_then(|cfg|cfg.get(1)?.parse::<u32>().ok());
                Ok(match count{Some(n)=>(0..n.min(10000)).map(|x|x.to_string()).collect(),None=>vec![if name.is_empty(){"0".into()}else{name}]})
            }
            "SQL Server"=>strings(self.query(&name,"SELECT name FROM sys.databases WHERE HAS_DBACCESS(name)=1 ORDER BY name")?),
            "ClickHouse"=>strings(self.query(&name,"SHOW DATABASES")?),
            "DuckDB"=>strings(self.query("","SELECT schema_name FROM information_schema.schemata WHERE catalog_name=current_database() ORDER BY 1")?),
            _=>strings(self.query("","SELECT USERNAME FROM ALL_USERS ORDER BY 1")?)
        }
    }
    fn detail(&mut self, name: &str) -> Result<Value> {
        let mut out = engine::empty_database(name);
        let names=match self.kind(){
            "MongoDB"=>self.mongo.as_ref().context("未连接")?.database(name).list_collection_names().run()?,
            "Redis"=>{
                let mut conn=self.redis(name)?;
                let mut cursor=0u64;
                let mut keys=std::collections::BTreeSet::new();
                loop{
                    let (next,items):(u64,Vec<String>)=redis::cmd("SCAN").arg(cursor).arg("COUNT").arg(500).query(&mut conn)?;
                    keys.extend(items);
                    ensure!(keys.len()<=100000,"键数量超过十万，请通过 SCAN 分批读取");
                    cursor=next;
                    if cursor==0{break;}
                }
                keys.into_iter().collect()
            }
            "ClickHouse"=>strings(self.query(name,"SHOW TABLES")?)?,
            "DuckDB"=>strings(self.query(name,"SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_catalog=current_database() ORDER BY 1")?)?,
            "SQL Server"=>{
                let records=self.query(name,"SELECT TABLE_SCHEMA,TABLE_NAME FROM INFORMATION_SCHEMA.TABLES ORDER BY 1,2")?;
                let mut schemas=std::collections::BTreeMap::new();
                for row in records.rows {
                    let schema=scalar(&row[0]);
                    let scope=schemas.entry(schema.clone()).or_insert_with(||engine::empty_database(&schema));
                    scope["tables"].as_array_mut().unwrap().push(table_meta(&scalar(&row[1]),Some(&schema)));
                }
                out["schemas"]=json!(schemas.into_values().collect::<Vec<_>>());
                return Ok(out);
            }
            _=>strings(self.query(name,"SELECT TABLE_NAME FROM ALL_TABLES WHERE OWNER=SYS_CONTEXT('USERENV','CURRENT_SCHEMA') ORDER BY 1")?)?
        };
        out["tables"] = Value::Array(names.iter().map(|n| table_meta(n, None)).collect());
        Ok(out)
    }
    fn query(&mut self, name: &str, sql: &str) -> Result<Data> {
        let c = &self.cfg;
        let user = text(c, "username");
        let password = text(c, "password");
        let secure = c["ssl"]["enabled"] == true;
        match self.kind() {
            "DuckDB" => {
                let conn = self.duck.as_ref().context("未打开文件")?;
                if !name.is_empty() {
                    conn.execute_batch(&format!("SET schema = '{}'", name.replace('\'', "''")))?;
                }
                let mut stmt = conn.prepare(sql)?;
                let mut rows = stmt.query([])?;
                let names = rows.as_ref().context("查询没有元数据")?.column_names();
                let mut data = Data {
                    names,
                    ..Default::default()
                };
                while let Some(row) = rows.next()? {
                    let mut cells = vec![];
                    for n in 0..data.names.len() {
                        use duckdb::types::Value as V;
                        cells.push(match row.get::<usize, V>(n)? {
                            V::Null => Value::Null,
                            V::Text(s) | V::Enum(s) => json!(s),
                            V::Boolean(b) => json!(b),
                            V::TinyInt(v) => json!(v),
                            V::SmallInt(v) => json!(v),
                            V::Int(v) => json!(v),
                            V::UInt(v) => json!(v),
                            V::UTinyInt(v) => json!(v),
                            V::USmallInt(v) => json!(v),
                            V::BigInt(v) => json!(v.to_string()),
                            V::UBigInt(v) => json!(v.to_string()),
                            V::HugeInt(v) => json!(v.to_string()),
                            V::Float(v) => json!(v),
                            V::Double(v) => json!(v),
                            V::Decimal(v) => json!(v.to_string()),
                            V::Blob(b) => engine::binary(&b),
                            v => json!(format!("{v:?}")),
                        });
                    }
                    data.rows.push(Value::Array(cells));
                }
                Ok(data)
            }
            "Redis" => {
                let mut conn = self.redis(name)?;
                let tokens = if sql.trim_start().starts_with('[') {
                    serde_json::from_str::<Vec<String>>(sql)?
                } else {
                    sql.split_whitespace().map(str::to_owned).collect()
                };
                let mut cmd = redis::cmd(tokens.first().context("请输入 Redis 命令")?);
                for v in &tokens[1..] {
                    cmd.arg(v);
                }
                let response = cmd.query::<redis::Value>(&mut conn)?;
                Ok(values(&["结果"], vec![json!([redis_value(response)])]))
            }
            "MongoDB" => {
                let cmd: Document =
                    serde_json::from_str(sql).context("请输入 MongoDB JSON 命令")?;
                let doc = self
                    .mongo
                    .as_ref()
                    .context("未连接")?
                    .database(name)
                    .run_command(cmd)
                    .run()?;
                Ok(values(&["文档"], vec![json!([doc])]))
            }
            "ClickHouse" => {
                let (host, port) = self.endpoint()?;
                let mut url = reqwest::Url::parse(if secure {
                    "https://localhost/"
                } else {
                    "http://localhost/"
                })?;
                url.set_host(Some(&host))?;
                url.set_port(Some(port))
                    .map_err(|_| anyhow::anyhow!("无效端口"))?;
                let mut builder = reqwest::blocking::Client::builder()
                    .timeout(self.timeout)
                    .redirect(reqwest::redirect::Policy::none());
                let ssl = &c["ssl"];
                if secure && !text(ssl, "caPath").is_empty() {
                    builder = builder.add_root_certificate(reqwest::Certificate::from_pem(
                        &std::fs::read(text(ssl, "caPath"))?,
                    )?);
                }
                if secure && (!text(ssl, "certPath").is_empty() || !text(ssl, "keyPath").is_empty())
                {
                    builder = builder.identity(reqwest::Identity::from_pkcs8_pem(
                        &std::fs::read(required(ssl, "certPath")?)?,
                        &std::fs::read(required(ssl, "keyPath")?)?,
                    )?);
                }
                let body = builder
                    .build()?
                    .post(url)
                    .basic_auth(user, Some(password))
                    .query(&[
                        ("database", name),
                        ("default_format", "JSONCompact"),
                        ("wait_end_of_query", "1"),
                    ])
                    .body(sql.to_owned())
                    .send()?
                    .error_for_status()?
                    .text()?;
                if body.trim().is_empty() {
                    return Ok(Data::default());
                }
                let result: Value = serde_json::from_str(&body)?;
                let names = array(&result, "meta")
                    .iter()
                    .map(|v| text(v, "name").to_owned())
                    .collect();
                Ok(Data {
                    names,
                    rows: result["data"]
                        .as_array()
                        .context("请使用默认 JSONCompact 格式")?
                        .clone(),
                    ..Default::default()
                })
            }
            "SQL Server" => {
                let (host, port) = self.endpoint()?;
                let mut cfg = tiberius::Config::new();
                cfg.host(host);
                cfg.port(port);
                cfg.authentication(tiberius::AuthMethod::sql_server(user, password));
                if !name.is_empty() {
                    cfg.database(name);
                }
                if secure {
                    cfg.encryption(tiberius::EncryptionLevel::Required);
                } else {
                    cfg.encryption(tiberius::EncryptionLevel::NotSupported);
                }
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()?;
                rt.block_on(async {
                    tokio::time::timeout(self.timeout, async {
                        let tcp = tokio::net::TcpStream::connect(cfg.get_addr()).await?;
                        let mut conn = tiberius::Client::connect(cfg, tcp.compat_write()).await?;
                        let mut stream = conn.simple_query(sql).await?;
                        let names = stream
                            .columns()
                            .await?
                            .unwrap_or_default()
                            .iter()
                            .map(|c| c.name().to_string())
                            .collect::<Vec<_>>();
                        let mut data = Data {
                            names,
                            ..Default::default()
                        };
                        for (index, rows) in stream.into_results().await?.into_iter().enumerate() {
                            let mut set = Data::default();
                            if let Some(row) = rows.first() {
                                set.names =
                                    row.columns().iter().map(|c| c.name().to_string()).collect();
                            }
                            for row in rows {
                                set.rows
                                    .push(Value::Array(row.into_iter().map(ms_value).collect()));
                            }
                            if index == 0 {
                                data.rows = set.rows;
                            } else if !set.names.is_empty() {
                                data.outputs.push(set);
                            }
                        }
                        Ok::<_, anyhow::Error>(data)
                    })
                    .await?
                })
            }
            "达梦" => {
                use std::{
                    io::Write,
                    process::{Command, Stdio},
                };
                let (host, port) = self.endpoint()?;
                let mut child = Command::new("python3")
                    .args(["-I", "-c", include_str!("dm_bridge.py")])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .context("达梦需要 Python 3 和官方 dmPython 驱动")?;
                let request = json!([host, port, user, password, name, sql]);
                child
                    .stdin
                    .take()
                    .context("无法连接达梦驱动")?
                    .write_all(request.to_string().as_bytes())?;
                let result = child.wait_with_output()?;
                ensure!(
                    result.status.success(),
                    "请安装达梦官方客户端和 dmPython 驱动"
                );
                let data: Value = serde_json::from_slice(&result.stdout)?;
                ensure!(
                    data["success"] == true,
                    "达梦执行失败：{}",
                    text(&data, "error")
                );
                Ok(Data {
                    names: serde_json::from_value(data["names"].clone())?,
                    rows: array(&data, "rows").to_vec(),
                    affected: data["affected"].as_u64().unwrap_or(0),
                    ..Default::default()
                })
            }
            _ => bail!("驱动不可用"),
        }
    }
}
fn table_meta(name: &str, schema: Option<&str>) -> Value {
    json!({"name":name,"schemaName":schema,"columns":[],"indexes":[],"foreignKeys":[],"checks":[],"triggers":[]})
}
fn ms_value(v: tiberius::ColumnData<'_>) -> Value {
    use tiberius::ColumnData::*;
    match v {
        U8(v) => json!(v),
        I16(v) => json!(v),
        I32(v) => json!(v),
        I64(v) => json!(v.map(|n| n.to_string())),
        F32(v) => json!(v),
        F64(v) => json!(v),
        Bit(v) => json!(v),
        String(v) => json!(v),
        Guid(v) => json!(v.map(|n| n.to_string())),
        Numeric(v) => json!(v.map(|n| n.to_string())),
        Binary(v) => v.map_or(Value::Null, |v| engine::binary(&v)),
        other => {
            let value = format!("{other:?}");
            if value.ends_with("(None)") {
                Value::Null
            } else {
                json!(value)
            }
        }
    }
}
fn redis_value(v: redis::Value) -> Value {
    use redis::Value::*;
    match v {
        Nil => Value::Null,
        Int(n) => json!(n.to_string()),
        Okay => json!("OK"),
        SimpleString(v) => json!(v),
        BulkString(v) => match std::str::from_utf8(&v) {
            Ok(s) => json!(s),
            Err(_) => engine::binary(&v),
        },
        Array(items) | Set(items) => Value::Array(items.into_iter().map(redis_value).collect()),
        other => json!(format!("{other:?}")),
    }
}

impl Driver {
    fn ident(&self, name: &str) -> String {
        match self.kind() {
            "SQL Server" => format!("[{}]", name.replace(']', "]]")),
            "ClickHouse" => format!(
                "\x60{}\x60",
                name.replace('\\', "\\\\").replace('\x60', "\\\x60")
            ),
            _ => quote(name),
        }
    }
    fn target(&self, i: &Value) -> Result<String> {
        let table = self.ident(required(i, "tableName")?);
        Ok(if self.kind() == "SQL Server" {
            format!(
                "{}.{}",
                self.ident(i["schemaName"].as_str().unwrap_or("dbo")),
                table
            )
        } else {
            table
        })
    }
    fn literal(&self, value: &Value) -> Result<String> {
        if let Some(s) = value.as_str() {
            ensure!(!s.contains('\0'), "字符串包含空字符");
            let escaped = s.replace('\'', "''");
            return Ok(match self.kind() {
                "ClickHouse" => format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'")),
                "SQL Server" => format!("N'{escaped}'"),
                _ => format!("'{escaped}'"),
            });
        }
        match value {
            Value::Null => Ok("NULL".into()),
            Value::Bool(b) => Ok(u8::from(*b).to_string()),
            Value::Number(n) => Ok(n.to_string()),
            _ => bail!("筛选值应为普通文本或数字"),
        }
    }
    fn filter_order(&self, i: &Value, columns: &[Value]) -> Result<(String, String)> {
        let find = |col: &str, arg: &str, lower: bool| {
            let source = match self.kind() {
                "ClickHouse" => format!("toString({col})"),
                "SQL Server" => format!("CAST({col} AS NVARCHAR(MAX))"),
                "达梦" => format!("TO_CHAR({col})"),
                _ => format!("CAST({col} AS VARCHAR)"),
            };
            let (x, y) = if lower {
                let f = if self.kind() == "ClickHouse" {
                    "lowerUTF8"
                } else {
                    "LOWER"
                };
                (format!("{f}({source})"), format!("{f}({arg})"))
            } else {
                (source, arg.to_owned())
            };
            match self.kind() {
                "SQL Server" => format!("CHARINDEX({y},{x})"),
                "ClickHouse" => format!("position({x},{y})"),
                _ => format!("instr({x},{y})"),
            }
        };
        tables::build_predicate(i, columns, |n| self.ident(n), |v| self.literal(v), find)
    }
    fn statistics(&mut self, i: &Value) -> Result<Value> {
        let name = required(i, "databaseName")?;
        let schema = self.literal(&json!(i["schemaName"].as_str().unwrap_or("dbo")))?;
        // Non-relational object statistics are requested only when opening details.
        if self.kind() == "Redis" {
            let key = required(i, "tableName")?;
            let mut conn = self.redis(name)?;
            let (kind, ttl): (String, i64) = redis::pipe()
                .cmd("TYPE")
                .arg(key)
                .cmd("TTL")
                .arg(key)
                .query(&mut conn)?;
            ensure!(ttl != -2, "键已过期或不存在");
            return Ok(json!({"success":true,"stats":[{"name":key,"keyType":kind,"ttl":ttl}]}));
        }
        if self.kind() == "MongoDB" {
            let table = required(i, "tableName")?;
            let doc = self
                .mongo
                .as_ref()
                .context("未连接")?
                .database(name)
                .run_command(doc! {"collStats":table})
                .run()?;
            let v = json!(doc);
            return Ok(
                json!({"success":true,"stats":[{"name":table,"rows":v["count"],"dataSize":v["storageSize"],"indexSize":v["totalIndexSize"],"totalSize":v["totalSize"],"indexes":v["nindexes"]}]}),
            );
        }
        if let Some(table) = i["tableName"].as_str() {
            let literal = self.literal(&json!(table))?;
            let sql = match self.kind() {
                "DuckDB" => format!(
                    "SELECT sql FROM duckdb_tables() WHERE database_name=current_database() AND schema_name=current_schema() AND table_name={literal}"
                ),
                "ClickHouse" => format!(
                    "SELECT create_table_query FROM system.tables WHERE database=currentDatabase() AND name={literal}"
                ),
                _ => bail!("此驱动不提供原始 DDL"),
            };
            let data = self.query(name, &sql)?;
            let ddl = data
                .rows
                .first()
                .and_then(|r| r[0].as_str())
                .filter(|v| !v.is_empty())
                .context("未获取到建表语句")?;
            return Ok(json!({"success":true,"source":ddl}));
        }
        let (sql, keys, fields) = match self.kind() {
            "DuckDB" => ("SELECT table_name,estimated_size,index_count,comment FROM duckdb_tables()
              WHERE database_name=current_database() AND schema_name=current_schema()".to_string(),
              "name rows indexes comment",
              "SELECT c.table_name,c.column_name,c.data_type,c.comment,EXISTS(SELECT 1 FROM duckdb_constraints() k WHERE k.database_name=c.database_name AND k.schema_name=c.schema_name AND k.table_name=c.table_name AND k.constraint_type='PRIMARY KEY' AND list_contains(k.constraint_column_names,c.column_name)) FROM duckdb_columns() c WHERE c.database_name=current_database() AND c.schema_name=current_schema() ORDER BY c.table_name,c.column_index".to_string()),
            "ClickHouse" => ("SELECT name,total_rows,total_bytes,engine,comment FROM system.tables WHERE database=currentDatabase()".to_string(),
              "name rows totalSize engine comment",
              "SELECT table,name,type,comment FROM system.columns WHERE database=currentDatabase() ORDER BY table,position".to_string()),
            "SQL Server" => (format!("SELECT t.name, p.n, CONVERT(varchar(19), t.create_date,120), (SELECT COUNT(*) FROM sys.indexes x WHERE x.object_id=t.object_id AND x.index_id>0), sz.bytes
              FROM sys.tables t LEFT JOIN (SELECT object_id,SUM(rows) n FROM sys.partitions WHERE index_id IN(0,1) GROUP BY object_id) p ON p.object_id=t.object_id
              LEFT JOIN (SELECT p.object_id,SUM(a.used_pages)*8192 AS bytes FROM sys.partitions p JOIN sys.allocation_units a
                  ON (a.type IN (1,3) AND a.container_id=p.hobt_id) OR (a.type=2 AND a.container_id=p.partition_id) GROUP BY p.object_id) sz ON t.object_id=sz.object_id
              WHERE SCHEMA_NAME(t.schema_id)={schema}"), "name rows created indexes totalSize",
              format!("SELECT t.name,c.name,TYPE_NAME(c.user_type_id),NULL,CASE WHEN k.column_id IS NULL THEN 0 ELSE 1 END
                 FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id LEFT JOIN
                 (SELECT i.object_id,ic.column_id FROM sys.indexes i JOIN sys.index_columns ic ON i.object_id=ic.object_id AND i.index_id=ic.index_id WHERE i.is_primary_key=1 AND ic.key_ordinal>0) k
                 ON k.object_id=t.object_id AND k.column_id=c.column_id WHERE SCHEMA_NAME(t.schema_id)={schema} ORDER BY t.name,c.column_id")),
            "达梦" => ("SELECT TABLE_NAME,NUM_ROWS,OWNER,LAST_ANALYZED FROM ALL_TABLES WHERE OWNER=SYS_CONTEXT('USERENV','CURRENT_SCHEMA')".to_string(),
              "name rows owner analyzed",
              "SELECT TABLE_NAME,COLUMN_NAME,DATA_TYPE,NULL FROM ALL_TAB_COLUMNS WHERE OWNER=SYS_CONTEXT('USERENV','CURRENT_SCHEMA') ORDER BY TABLE_NAME,COLUMN_ID".to_string()),
            _ => bail!("当前驱动未提供表统计"),
        };
        let field_keys = if matches!(self.kind(), "SQL Server" | "DuckDB") {
            "table name type comment primary"
        } else {
            "table name type comment"
        };
        let stats = self
            .query(name, &sql)
            .and_then(|d| table_stats::records(d, keys));
        let columns = self
            .query(name, &fields)
            .and_then(|d| table_stats::records(d, field_keys));
        let mut response = json!({"success":true});
        match stats {
            Ok(rows) => response["stats"] = Value::Array(rows),
            Err(e) => response["statsError"] = json!(e.to_string()),
        }
        match columns {
            Ok(rows) => response["columns"] = Value::Array(rows),
            Err(e) => response["columnError"] = json!(e.to_string()),
        }
        Ok(response)
    }
    fn definition(&mut self, i: &Value) -> Result<Value> {
        let name = required(i, "databaseName")?;
        let table = required(i, "tableName")?;
        let lit = |v: &str| self.literal(&json!(v));
        let data=match self.kind(){
            "Redis"=>values(&[],vec![json!(["键","TEXT"]),json!(["类型","TEXT"]),json!(["过期秒数","INTEGER"]),json!(["值","JSON"])]),
            "MongoDB"=>values(&[],vec![json!(["_id","ObjectId"]),json!(["文档","JSON"])]),
            "ClickHouse"=>self.query(name,&format!("DESCRIBE TABLE {}",self.target(i)?))?,
            "达梦"=>self.query(name,&format!("SELECT COLUMN_NAME,DATA_TYPE FROM ALL_TAB_COLUMNS WHERE OWNER=SYS_CONTEXT('USERENV','CURRENT_SCHEMA') AND TABLE_NAME={} ORDER BY COLUMN_ID",lit(table)?))?,
            _=>{
                let schema=if self.kind()=="DuckDB"{name}else{i["schemaName"].as_str().unwrap_or("dbo")};
                self.query(name,&format!("SELECT COLUMN_NAME,DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA={} AND TABLE_NAME={} ORDER BY ORDINAL_POSITION",lit(schema)?,lit(table)?))?
            }
        };
        let cols=data.rows.iter().map(|v|json!({"name":v[0],"type":v[1],"typeDefinition":v[1],"primaryKey":self.kind()=="MongoDB"&&v[0]=="_id","notNull":false})).collect::<Vec<_>>();
        ensure!(!cols.is_empty(), "未找到表的字段");
        Ok(json!({"success":true,"columns":cols,"indexes":[],"foreignKeys":[]}))
    }
    fn browse(&mut self, state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
        let start = Instant::now();
        let name = required(i, "databaseName")?;
        let table = required(i, "tableName")?;
        let limit = i["limit"].as_u64().unwrap_or(100).clamp(1, 50000) as usize;
        let offset = i["offset"].as_u64().unwrap_or(0);
        let mut sql = String::new();
        let mut fields = Vec::new();
        let native = matches!(self.kind(), "MongoDB" | "Redis");
        if native {
            ensure!(
                array(&i["filter"], "filters").is_empty()
                    && text(&i["search"], "value").is_empty()
                    && array(i, "sort").is_empty(),
                "请在查询编辑器中使用原生命令筛选和排序"
            );
        }
        let (mut data, total) = match self.kind() {
            "MongoDB" => {
                let collection = self
                    .mongo
                    .as_ref()
                    .context("未连接")?
                    .database(name)
                    .collection::<Document>(table);
                let total = collection.count_documents(doc! {}).run()?;
                let cursor = collection
                    .find(doc! {})
                    .sort(doc! {"_id":1})
                    .skip(offset)
                    .limit(limit as i64)
                    .run()?;
                let mut records = vec![];
                for row in cursor {
                    let row = row?;
                    records.push(json!([row.get("_id"), row]));
                }
                (values(&["_id", "文档"], records), total)
            }
            "Redis" => {
                let mut conn = self.redis(name)?;
                let kind = redis::cmd("TYPE").arg(table).query::<String>(&mut conn)?;
                let ttl = redis::cmd("TTL").arg(table).query::<i64>(&mut conn)?;
                let mut cmd = match kind.as_str() {
                    "string" => redis::cmd("GET"),
                    "hash" => redis::cmd("HGETALL"),
                    "list" => redis::cmd("LRANGE"),
                    "zset" => redis::cmd("ZRANGE"),
                    "set" => redis::cmd("SMEMBERS"),
                    _ => bail!("键已过期或类型不可用"),
                };
                cmd.arg(table);
                if matches!(kind.as_str(), "list" | "zset") {
                    cmd.arg(0).arg(-1);
                }
                if kind == "zset" {
                    cmd.arg("WITHSCORES");
                }
                let v = redis_value(cmd.query(&mut conn)?);
                (
                    values(
                        &["键", "类型", "过期秒数", "值"],
                        vec![json!([table, kind, ttl, v])],
                    ),
                    1,
                )
            }
            _ => {
                let meta = self.definition(i)?;
                fields = array(&meta, "columns").to_vec();
                let (filter, mut order) = self.filter_order(i, &fields)?;
                let target = self.target(i)?;
                let from = format!(" FROM {target}{filter}");
                let count = if self.kind() == "SQL Server" {
                    "COUNT_BIG(*)"
                } else {
                    "COUNT(*)"
                };
                let total = self
                    .query(name, &format!("SELECT {count}{from}"))?
                    .count()?;
                if cmd == "tables_count_page" {
                    return Ok(json!({"success":true,"total":total}));
                }
                let page = if matches!(self.kind(), "SQL Server" | "达梦") {
                    if self.kind() == "SQL Server" && order.is_empty() {
                        order = " ORDER BY (SELECT NULL)".into();
                    }
                    format!("OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
                } else {
                    format!("LIMIT {limit} OFFSET {offset}")
                };
                sql = format!("SELECT *{from}{order} {page}");
                let data = self.query(name, &sql)?;
                (data, total as u64)
            }
        };
        if cmd == "tables_count_page" {
            return Ok(json!({"success":true,"total":total}));
        }
        let more = offset + (data.rows.len() as u64) < total;
        if cmd == "tables_read_data" {
            return Ok(
                json!({"success":true,"totalRows":total,"columns":data.names,"rows":data.objects(),"hasNext":more}),
            );
        }
        let columns = data
            .names
            .iter()
            .map(|n| {
                let ty = fields
                    .iter()
                    .find(|f| f["name"] == n.as_str())
                    .and_then(|f| f["type"].as_str())
                    .unwrap_or("TEXT");
                json!({"name":n,"type":ty,"primary":false,"nullable":true,"generated":true})
            })
            .collect::<Vec<_>>();
        let meta = json!({"name":table,"columns":columns,"isView":true});
        data.affected = 0;
        tables::cache_page(state, i, meta, data, Some(total as i64), more, sql, start)
    }
}

pub fn dispatch(state: &Backend, conn: i64, d: &mut Driver, cmd: &str, i: &Value) -> Result<Value> {
    if cmd != "queries_run" || (d.duck.is_none() && array(i, "parts").len() < 2) {
        return execute(state, conn, d, cmd, i, None);
    }
    let job = Arc::new(queries::Job::new());
    if let Some(duck) = &d.duck {
        let handle = duck.interrupt_handle();
        job.set_interrupt(move || {
            handle.interrupt();
            Ok(())
        })?;
    }
    let key = required(i, "jobId")?;
    {
        let mut jobs = lock(&state.jobs)?;
        ensure!(!jobs.contains_key(key), "重复的查询任务");
        jobs.insert(key.to_string(), job.clone());
    }
    let (done, rx) = std::sync::mpsc::channel::<()>();
    let timer = job.clone();
    let secs = i["timeoutSeconds"].as_u64().unwrap_or(60).clamp(1, 3600);
    std::thread::spawn(move || {
        if matches!(
            rx.recv_timeout(Duration::from_secs(secs)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ) {
            let _ = timer.stop(true);
        }
    });
    let result = execute(state, conn, d, cmd, i, Some(&job));
    let _ = done.send(());
    job.clear()?;
    lock(&state.jobs)?.remove(key);
    result
}
fn execute(
    state: &Backend,
    conn: i64,
    d: &mut Driver,
    cmd: &str,
    i: &Value,
    job: Option<&queries::Job>,
) -> Result<Value> {
    if cmd == "connections_read_database_detail" {
        return d.detail(required(i, "databaseName")?);
    }
    if cmd == "tables_statistics" {
        return d.statistics(i);
    }
    if cmd == "designer_get_definition" {
        return d.definition(i);
    }
    if matches!(cmd, "sidebar_export_data" | "transfer_export_custom_data") {
        ensure!(
            !matches!(d.kind(), "Redis" | "MongoDB"),
            "请在命令查询结果中导出"
        );
        let mut data = d.query(
            required(i, "databaseName")?,
            &format!("SELECT * FROM {}", d.target(i)?),
        )?;
        let cols = array(i, "selectedColumns");
        if !cols.is_empty() {
            let positions = cols
                .iter()
                .map(|key| {
                    data.names
                        .iter()
                        .position(|n| key == n)
                        .context("导出字段不存在")
                })
                .collect::<Result<Vec<_>>>()?;
            data.names = positions.iter().map(|&n| data.names[n].clone()).collect();
            for row in &mut data.rows {
                *row = Value::Array(positions.iter().map(|&n| row[n].clone()).collect());
            }
        }
        return transfer::save_rows(state, data, i);
    }
    if cmd.starts_with("tables_") {
        return d.browse(state, cmd, i);
    }
    ensure!(
        cmd != "queries_begin_transaction" && i["policy"] != "atomic",
        "此驱动不支持跨请求事务"
    );
    ensure!(
        !matches!(i["plan"], Value::Bool(true) | Value::String(_)),
        "请使用驱动原生执行计划语句"
    );
    let single = cmd == "queries_execute";
    let name = text(i, if single { "databaseName" } else { "database" });
    let source = text(i, if single { "sql" } else { "source" });
    let mut parts = if single {
        vec![json!({"sql":source})]
    } else {
        array(i, "parts").to_vec()
    };
    ensure!(!parts.is_empty(), "缺少语句");
    let size = i[if single { "limit" } else { "size" }]
        .as_u64()
        .unwrap_or(1000)
        .clamp(1, 5000) as usize;
    let start = Instant::now();
    let mut errors = 0;
    let mut success = 0;
    let mut message = "执行成功".to_owned();
    let mut skipped_by_stop = false;
    for (index, part) in parts.iter_mut().enumerate() {
        part["index"] = json!(index + 1);
        part["database"] = json!(name);
        if job.is_some_and(|j| j.stopped()) {
            skipped_by_stop = true;
            part["status"] = json!("skipped");
            continue;
        }
        if errors > 0 && i["policy"] != "continue" {
            part["status"] = json!("skipped");
            continue;
        }
        let tick = Instant::now();
        let result = (|| -> Result<Data> {
            ensure!(!job.is_some_and(|j| j.stopped()), "已取消查询");
            ensure!(part["control"] != true, "此驱动的事务控制不可用");
            if i["readOnly"] == true {
                let sql = required(part, "sql")?;
                let allowed = match d.kind() {
                    "MongoDB" => {
                        let cmd: Document = serde_json::from_str(sql)?;
                        cmd.keys().next().is_some_and(|v| {
                            matches!(
                                v.as_str(),
                                "find" | "count" | "distinct" | "listCollections" | "ping"
                            )
                        })
                    }
                    "Redis" => {
                        let args = if sql.starts_with('[') {
                            serde_json::from_str::<Vec<String>>(sql)?
                        } else {
                            sql.split_whitespace().map(str::to_owned).collect()
                        };
                        args.first().is_some_and(|v| {
                            matches!(
                                v.to_ascii_uppercase().as_str(),
                                "GET"
                                    | "MGET"
                                    | "HGET"
                                    | "HGETALL"
                                    | "SCARD"
                                    | "SMEMBERS"
                                    | "LRANGE"
                                    | "ZRANGE"
                                    | "PING"
                                    | "TYPE"
                                    | "TTL"
                                    | "SCAN"
                                    | "DBSIZE"
                            )
                        })
                    }
                    _ => {
                        part["write"] == false
                            && matches!(
                                text(part, "kind"),
                                "SELECT" | "SHOW" | "DESCRIBE" | "DESC" | "VALUES"
                            )
                    }
                };
                ensure!(allowed, "只读模式下不能执行该命令");
            }
            ensure!(
                array(part, "parameters").is_empty(),
                "此驱动暂不支持绑定参数"
            );
            d.query(name, required(part, "sql")?)
        })();
        part["durationMs"] = json!(tick.elapsed().as_millis());
        match result {
            Ok(mut data) => {
                if single {
                    part["columns"] = json!(data.names);
                    part["truncated"] = json!(data.rows.len() > size);
                    data.rows.truncate(size);
                    part["rows"] = json!(data.objects());
                    part["affectedRows"] = json!(data.affected);
                } else {
                    queries::page(state, conn, name, text(i, "session"), size, part, data)?;
                }
                success += 1;
                part["success"] = json!(true);
                part["status"] = json!("success");
                part["message"] = json!("执行成功");
            }
            Err(e) => {
                errors += 1;
                message = e.to_string();
                part["success"] = json!(false);
                part["status"] = json!("failed");
                part["message"] = json!(message);
                part["error"] = json!({"message":message});
            }
        }
    }
    let mut result = if single { parts[0].clone() } else { json!({}) };
    let cancelled = skipped_by_stop || (errors > 0 && job.is_some_and(|j| j.stopped()));
    let timed = cancelled && job.is_some_and(|j| j.timed_out());
    if cancelled {
        let reason = if timed { "执行超时" } else { "已停止" };
        message = format!(
            "{reason}，成功 {success} 条，失败 {errors} 条，跳过 {} 条。已完成的操作不会自动回滚。",
            parts.len() - errors - success
        );
    }
    let fields = json!({"success":errors==0 && !cancelled,"message":message,"successCount":success,"errorCount":errors,"queryCount":parts.len(),
        "currentDatabase":name,"status":if timed{"timeout"}else if cancelled{"cancelled"}else if errors==0{"success"}else if success>0{"partial"}else{"failed"},"source":source,
        "durationMs":start.elapsed().as_millis(),"jobId":i["jobId"],"startTime":chrono::Utc::now().to_rfc3339(),"transaction":null,"statementResults":parts});
    result
        .as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    if i["historyDays"] != 0 {
        let _ = store::purge_history(&*lock(&state.db)?, i["historyDays"].as_i64().unwrap_or(30));
        let _ = store::record(state, conn, name, source, &result);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stopped_batch_does_not_execute_remaining_statements() -> Result<()> {
        let state = Backend::new(rusqlite::Connection::open_in_memory()?);
        let mut driver = Driver::new(json!({"engine":"DuckDB","host":":memory:"}))?;
        let job = queries::Job::new();
        job.stop(false)?;
        let request = json!({"policy":"continue","historyDays":0,"parts":[{"sql":"SELECT 1"},{"sql":"SELECT 2"}]});
        let result = execute(&state, 1, &mut driver, "queries_run", &request, Some(&job))?;
        assert_eq!(result["status"], "cancelled");
        assert_eq!(result["success"], false);
        assert!(
            array(&result, "statementResults")
                .iter()
                .all(|p| p["status"] == "skipped")
        );
        Ok(())
    }
    #[test]
    fn duckdb_sql_and_browse() -> Result<()> {
        let mut driver = Driver::new(json!({"engine":"DuckDB","host":":memory:"}))?;
        assert!(driver.names()?.iter().any(|v| v == "main"));
        driver.query(
            "main",
            "CREATE TABLE users(id INTEGER PRIMARY KEY, name VARCHAR)",
        )?;
        driver.query("main", "INSERT INTO users VALUES (1,'张三')")?;
        let stats = driver.statistics(&json!({"databaseName":"main"}))?;
        assert_eq!(stats["stats"][0]["name"], "users");
        assert_eq!(stats["columns"][1]["name"], "name");
        assert_eq!(stats["columns"][0]["primary"], true);
        assert!(stats["stats"][0]["ddl"].is_null());
        let ddl = driver.statistics(&json!({"databaseName":"main","tableName":"users"}))?;
        assert!(ddl["source"].as_str().unwrap().contains("CREATE TABLE"));
        let state = Backend::new(Connection::open_in_memory()?);
        let data = driver.browse(
            &state,
            "tables_read_data",
            &json!({"databaseName":"main","tableName":"users"}),
        )?;
        assert_eq!(data["rows"][0]["name"], "张三");
        driver.query(
            "main",
            "INSERT INTO users VALUES (2,'Alice'), (3,'aLiCe Li'), (4,'O''Brien')",
        )?;
        let mut input = json!({"connectionId":1,"databaseName":"main","tableName":"users",
            "search":{"value":"ALICE"},"sort":[{"name":"id","dir":-1}],"limit":1});
        let page = driver.browse(&state, "tables_browse", &input)?;
        assert_eq!(page["total"], 2);
        assert_eq!(page["rows"][0][0], 3);
        assert_eq!(page["fields"][0]["type"], "INTEGER");
        input["search"] = Value::Null;
        input["filter"] =
            json!({"filters":[{"operator":"equals","column":"name","value":"O'Brien"}]});
        let count = driver.browse(&state, "tables_count_page", &input)?;
        assert_eq!(count["total"], 1);
        input["sort"][0]["name"] = json!("unknown");
        assert!(driver.browse(&state, "tables_browse", &input).is_err());
        Ok(())
    }
}
