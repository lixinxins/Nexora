use super::*;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Weak;
use std::sync::mpsc;

// DuckDB 的文件和内存库必须保留原句柄。网络驱动仅持有配置，执行期间不锁整个配置。
pub struct Profile {
    cfg: Value,
    generation: u64,
    local: Option<Mutex<Driver>>,
    mongo: Mutex<Option<(Instant, Value, Weak<Mongo>)>>,
}

fn settings(opts: &Value) -> Value {
    json!([
        opts["poolMax"],
        opts["poolGlobalMax"],
        opts["poolIdle"],
        opts["poolLifetime"],
        opts["connectTimeout"]
    ])
}

impl Profile {
    pub fn new(cfg: Value, generation: u64) -> Result<Self> {
        let local = if cfg["engine"] == "DuckDB" {
            Some(Mutex::new(Driver::new(cfg.clone())?))
        } else {
            None
        };
        Ok(Self {
            cfg,
            generation,
            local,
            mongo: Mutex::default(),
        })
    }

    fn create(&self, opts: &Value) -> Result<Driver> {
        let mut cfg = self.cfg.clone();
        cfg["preferences"] = opts.clone();
        if cfg["engine"] != "MongoDB" {
            return Driver::new(cfg);
        }
        // 每个配置共用原生 MongoClient，避免每个借用槽各建一个拓扑监控器。
        let mut shared = lock(&self.mongo)?;
        let signature = settings(opts);
        let lifetime = pool::Limits::read(opts).lifetime;
        let client = shared.as_ref().and_then(|(born, prev, weak)| {
            if prev == &signature && born.elapsed() < lifetime {
                weak.upgrade()
            } else {
                None
            }
        });
        if let Some(client) = client {
            return Driver::build(cfg, Some(client));
        }
        let driver = Driver::new(cfg)?;
        *shared = Some((
            Instant::now(),
            signature,
            Arc::downgrade(driver.mongo.as_ref().context("MongoDB 未连接")?),
        ));
        Ok(driver)
    }

    fn run(
        &self,
        state: &Backend,
        id: i64,
        name: &str,
        run: impl FnOnce(&mut Driver) -> Result<Value>,
    ) -> Result<Value> {
        if let Some(local) = &self.local {
            return run(&mut *lock(local)?);
        }
        let opts = state.options(id)?;
        let key = match text(&self.cfg, "engine") {
            "ClickHouse" | "MongoDB" => "",
            "Redis" if name.is_empty() => "0",
            _ => name,
        };
        state
            .pool
            .with_driver(id, key, self.generation, &opts, || self.create(&opts), run)
    }

    pub fn names(&self, state: &Backend, id: i64) -> Result<Vec<String>> {
        let name = if self.cfg["engine"] == "达梦" {
            ""
        } else {
            text(&self.cfg, "defaultDatabase")
        };
        let list = self.run(state, id, name, |d| Ok(json!(d.names()?)))?;
        Ok(serde_json::from_value(list)?)
    }

    pub fn execute(&self, state: &Backend, id: i64, cmd: &str, i: &Value) -> Result<Value> {
        let name = text(
            i,
            if cmd == "queries_run" {
                "database"
            } else {
                "databaseName"
            },
        );
        self.run(state, id, name, |d| dispatch(state, id, d, cmd, i))
    }
}

pub(super) struct MsConnection {
    client: tiberius::Client<tokio_util::compat::Compat<tokio::net::TcpStream>>,
    runtime: tokio::runtime::Runtime,
}

impl MsConnection {
    pub fn connect(config: tiberius::Config, timeout: Duration) -> Result<Self> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let client = runtime.block_on(async {
            tokio::time::timeout(timeout, async {
                let tcp = tokio::net::TcpStream::connect(config.get_addr()).await?;
                Ok::<_, anyhow::Error>(tiberius::Client::connect(config, tcp.compat_write()).await?)
            })
            .await?
        })?;
        Ok(Self { client, runtime })
    }

    pub fn query(&mut self, sql: &str, timeout: Duration) -> Result<Data> {
        self.runtime.block_on(async {
            tokio::time::timeout(timeout, async {
                let mut stream = self.client.simple_query(sql).await?;
                let names = stream
                    .columns()
                    .await?
                    .unwrap_or_default()
                    .iter()
                    .map(|c| c.name().to_string())
                    .collect();
                let mut data = Data {
                    names,
                    ..Default::default()
                };
                for (index, rows) in stream.into_results().await?.into_iter().enumerate() {
                    let mut set = Data::default();
                    if let Some(row) = rows.first() {
                        set.names = row.columns().iter().map(|c| c.name().to_string()).collect();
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
}

pub(super) struct DmConnection {
    child: Child,
    input: Option<ChildStdin>,
    output: mpsc::Receiver<std::io::Result<String>>,
    timeout: Duration,
}

impl DmConnection {
    pub fn connect(config: Value, timeout: Duration) -> Result<Self> {
        let mut child = Command::new("python3")
            .args(["-I", "-u", "-c", include_str!("../dm_bridge.py")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("达梦需要 Python 3 和官方 dmPython 驱动")?;
        let input = child.stdin.take().context("无法连接达梦驱动")?;
        let reader = BufReader::new(child.stdout.take().context("无法读取达梦响应")?);
        let (tx, output) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for line in reader.lines() {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut conn = Self {
            child,
            input: Some(input),
            output,
            timeout,
        };
        conn.request(config)?;
        Ok(conn)
    }
    fn request(&mut self, request: Value) -> Result<Value> {
        let input = self.input.as_mut().context("达梦驱动已关闭")?;
        writeln!(input, "{request}")?;
        input.flush()?;
        let line = self
            .output
            .recv_timeout(self.timeout)
            .map_err(|e| match e {
                mpsc::RecvTimeoutError::Timeout => anyhow::anyhow!("达梦响应超时，请核对执行结果"),
                mpsc::RecvTimeoutError::Disconnected => {
                    anyhow::anyhow!("达梦驱动已退出，请检查 dmPython 客户端")
                }
            })??;
        let data: Value = serde_json::from_str(&line)?;
        ensure!(
            data["success"] == true,
            "达梦执行失败：{}",
            text(&data, "error")
        );
        Ok(data)
    }
    pub fn query(&mut self, sql: &str) -> Result<Data> {
        let data = self.request(json!(sql))?;
        Ok(Data {
            names: serde_json::from_value(data["names"].clone())?,
            rows: array(&data, "rows").to_vec(),
            affected: data["affected"].as_u64().unwrap_or(0),
            ..Default::default()
        })
    }
}
impl Drop for DmConnection {
    fn drop(&mut self) {
        drop(self.input.take());
        for _ in 0..5 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Driver {
    pub(crate) fn healthy(&mut self, opts: &Value) -> bool {
        if settings(opts) != settings(&self.cfg["preferences"]) {
            return false;
        }
        if let Some(conn) = &mut self.redis_conn {
            return redis::cmd("PING")
                .query::<String>(conn)
                .is_ok_and(|v| v == "PONG");
        }
        if let Some(conn) = &mut self.ms {
            return conn.query("SELECT 1", self.timeout).is_ok();
        }
        if let Some(conn) = &mut self.dm {
            return conn.query("SELECT 1 FROM DUAL").is_ok();
        }
        true
    }

    pub(crate) fn reusable(&self) -> bool {
        !self.discard
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::{TcpListener, TcpStream};

    fn fixture(engine: &str) -> Result<(Backend, Profile, TcpListener)> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let state = Backend::new(Connection::open_in_memory()?);
        *lock(&state.prefs)? = json!({"values":{"connectTimeout":2,"poolMax":2,"poolGlobalMax":3}});
        let profile = Profile::new(
            json!({"engine":engine,"host":"127.0.0.1","port":listener.local_addr()?.port()}),
            0,
        )?;
        Ok((state, profile, listener))
    }

    fn accept(listener: &TcpListener) -> Result<BufReader<TcpStream>> {
        let (socket, _) = listener.accept()?;
        socket.set_read_timeout(Some(Duration::from_secs(3)))?;
        Ok(BufReader::new(socket))
    }

    #[test]
    fn clickhouse_reuses_client_across_databases_after_server_close() -> Result<()> {
        let (state, profile, listener) = fixture("ClickHouse")?;
        let server = std::thread::spawn(move || -> Result<()> {
            for name in ["one", "two"] {
                let mut reader = accept(&listener)?;
                let mut line = String::new();
                reader.read_line(&mut line)?;
                ensure!(
                    line.contains(&format!("database={name}")),
                    "wrong db: {line}"
                );
                let mut size = 0;
                loop {
                    line.clear();
                    ensure!(reader.read_line(&mut line)? > 0, "unexpected eof");
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        size = n.trim().parse()?;
                    }
                }
                let mut sql = vec![0; size];
                reader.read_exact(&mut sql)?;
                assert_eq!(sql, b"SELECT 1");
                let body = r#"{"meta":[{"name":"v"}],"data":[[1]]}"#;
                write!(
                    reader.get_mut(),
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )?;
            }
            Ok(())
        });
        let mut previous = None;
        for name in ["one", "two"] {
            let res = profile.run(&state, 1, name, |d| {
                let data = d.query(name, "SELECT 1")?;
                let client = d.http.as_ref().unwrap();
                if let Some(prev) = &previous {
                    assert!(Arc::ptr_eq(prev, client));
                }
                previous = Some(client.clone());
                Ok(json!(data.rows))
            })?;
            assert_eq!(res, json!([[1]]));
        }
        server.join().unwrap()
    }

    #[test]
    fn redis_reuse_and_session_discard() -> Result<()> {
        let (state, profile, listener) = fixture("Redis")?;
        let server = std::thread::spawn(move || -> Result<()> {
            for expected in [vec!["GET", "GET", "SELECT"], vec!["GET"]] {
                let mut reader = accept(&listener)?;
                let mut actual = vec![];
                while actual.len() < expected.len() {
                    let mut line = String::new();
                    ensure!(reader.read_line(&mut line)? > 0, "early disconnect");
                    let n = line
                        .trim()
                        .strip_prefix('*')
                        .context("expected array")?
                        .parse::<usize>()?;
                    let mut args = vec![];
                    for _ in 0..n {
                        line.clear();
                        reader.read_line(&mut line)?;
                        line.clear();
                        reader.read_line(&mut line)?;
                        args.push(line.trim().to_owned());
                    }
                    let reply = match args[0].as_str() {
                        "CLIENT" => "+OK\r\n",
                        "PING" => "+PONG\r\n",
                        "GET" => {
                            actual.push("GET");
                            "$1\r\nx\r\n"
                        }
                        "SELECT" => {
                            actual.push("SELECT");
                            "+OK\r\n"
                        }
                        _ => bail!("unexpected command"),
                    };
                    reader.get_mut().write_all(reply.as_bytes())?;
                }
                assert_eq!(actual, expected);
            }
            Ok(())
        });
        for sql in ["GET k", "GET k", "SELECT 2", "GET k"] {
            let res = profile.execute(
                &state,
                1,
                "queries_execute",
                &json!({"databaseName":"0","sql":sql,"historyDays":0}),
            )?;
            ensure!(res["success"] == true, "{res}");
        }
        server.join().unwrap()
    }

    #[test]
    fn mongodb_slots_share_one_native_client_and_refresh_settings() -> Result<()> {
        let (state, profile, _listener) = fixture("MongoDB")?;
        let opts = state.options(1)?;
        let first = profile.create(&opts)?.mongo.unwrap();
        let second = profile.create(&opts)?.mongo.unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        let changed = profile.create(&json!({"poolMax":3}))?.mongo.unwrap();
        assert!(!Arc::ptr_eq(&first, &changed));
        Ok(())
    }

    #[test]
    fn network_profiles_share_limits_and_discard_failed_leases() -> Result<()> {
        for engine in ["SQL Server", "达梦", "Redis", "ClickHouse"] {
            let (state, profile, _) = fixture(engine)?;
            profile.run(&state, 1, "a", |d| {
                d.cfg["marker"] = json!(true);
                profile.run(&state, 1, "a", |other| {
                    assert!(other.cfg["marker"].is_null());
                    Ok(ok())
                })
            })?;
            profile.run(&state, 1, "a", |d| {
                assert_eq!(d.cfg["marker"], true);
                Ok(json!({"success":false}))
            })?;
            profile.run(&state, 1, "a", |d| {
                assert!(d.cfg["marker"].is_null());
                Ok(ok())
            })?;
            state.pool.invalidate(1)?;
            assert!(profile.run(&state, 1, "a", |_| Ok(ok())).is_err());
        }
        Ok(())
    }
}
