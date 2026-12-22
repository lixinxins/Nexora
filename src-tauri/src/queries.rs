use crate::*;
use engine::{Data, Db, Dialect};
use std::{
    io::{BufRead, BufReader},
    sync::{
        Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

pub struct Session {
    pub conn: i64,
    database: String,
    client: Arc<Mutex<Db>>,
    used: Instant,
    points: Vec<(String, usize, u64)>,
    tx: Option<(usize, u64)>,
}
impl Session {
    fn view(&self) -> Value {
        self.tx.map_or(Value::Null,|(count,changes)|json!({"active":true,"count":count,"changes":changes,"savepoints":self.points.iter().map(|p|&p.0).collect::<Vec<_>>()}))
    }
}
pub struct Cursor {
    pub conn: i64,
    session: String,
    database: String,
    rows: BufReader<std::fs::File>,
    remaining: usize,
    size: usize,
    time: Instant,
}
pub struct Job {
    stopped: AtomicBool,
    timeout: AtomicBool,
    interrupt: Mutex<Option<Box<dyn Fn() -> Result<()> + Send>>>,
}
impl Job {
    pub(crate) fn new() -> Self {
        Self {
            stopped: AtomicBool::new(false),
            timeout: AtomicBool::new(false),
            interrupt: Mutex::new(None),
        }
    }
    pub(crate) fn set_interrupt(&self, f: impl Fn() -> Result<()> + Send + 'static) -> Result<()> {
        *lock(&self.interrupt)? = Some(Box::new(f));
        Ok(())
    }
    pub(crate) fn timed_out(&self) -> bool {
        self.timeout.load(Ordering::Acquire)
    }
    pub(crate) fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }
    pub(crate) fn clear(&self) -> Result<()> {
        *lock(&self.interrupt)? = None;
        Ok(())
    }

    pub(crate) fn stop(&self, timeout: bool) -> Result<()> {
        let guard = lock(&self.interrupt)?;
        self.stopped.store(true, Ordering::Release);
        if timeout {
            self.timeout.store(true, Ordering::Release);
        }
        if let Some(f) = guard.as_ref() {
            f()?;
        }
        Ok(())
    }
    pub(crate) fn arm(&self, state: &Backend, conn: i64, db: &Db) -> Result<()> {
        let interrupt: Box<dyn Fn() -> Result<()> + Send> = match db {
            Db::Pg(client, connector) => {
                let token = client.cancel_token();
                let connector = connector.clone();
                Box::new(move || {
                    if let Some(tls) = &connector {
                        token.cancel_query(tls.clone())?;
                    } else {
                        token.cancel_query(postgres::NoTls)?;
                    }
                    Ok(())
                })
            }
            Db::Lite(client) => {
                let handle = client.get_interrupt_handle();
                Box::new(move || {
                    handle.interrupt();
                    Ok(())
                })
            }
            Db::My(client) => {
                let cfg = connections::credentials(state, conn, None)?;
                let pid = client.connection_id();
                Box::new(move || engine::connect(&cfg, "")?.command(&format!("KILL QUERY {pid}")))
            }
        };
        *lock(&self.interrupt)? = Some(interrupt);
        Ok(())
    }
}

fn session(state: &Backend, conn: i64, db: &str, key: &str) -> Result<Arc<Mutex<Session>>> {
    let prior = lock(&state.sessions)?.get(key).cloned();
    if let Some(handle) = &prior {
        let mut s = handle
            .try_lock()
            .map_err(|_| anyhow::anyhow!("会话正在执行查询"))?;
        if s.conn == conn && s.database == db {
            let prefs = state.options(conn)?;
            let idle = prefs["idleTimeout"].as_u64().unwrap_or_default();
            let stale = idle > 0 && s.used.elapsed().as_secs() >= idle * 60;
            let reconnect = prefs["reconnect"] == true
                && s.tx.is_none()
                && !stale
                && lock(&s.client)?.command("SELECT 1").is_err();
            if s.tx.is_some() || (!stale && !reconnect) {
                s.used = Instant::now();
                return Ok(handle.clone());
            }
        }
        ensure!(s.tx.is_none(), "请先结束当前事务");
    }
    let client = state.client(conn, db, true)?;
    let handle = Arc::new(Mutex::new(Session {
        conn,
        database: db.into(),
        client,
        used: Instant::now(),
        tx: None,
        points: vec![],
    }));
    let mut sessions = lock(&state.sessions)?;
    ensure!(lock(&state.open)?.contains_key(&conn), "连接已关闭");
    ensure!(
        match (&prior, sessions.get(key)) {
            (None, None) => true,
            (Some(old), Some(current)) =>
                Arc::ptr_eq(old, current) && Arc::strong_count(current) == 2,
            _ => false,
        },
        "会话已变化，请重试"
    );
    sessions.insert(key.to_string(), handle.clone());
    Ok(handle)
}

pub fn control(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    match cmd {
        "queries_cancel" => {
            let job = lock(&state.jobs)?.get(required(i, "jobId")?).cloned();
            if let Some(job) = job {
                job.stop(false)?;
            }
        }
        "queries_fetch_more" | "queries_close_cursor" => {
            let key = required(i, "cursorId")?;
            let mut cursors = lock(&state.cursors)?;
            if cmd == "queries_close_cursor" {
                cursors.remove(key);
                return Ok(ok());
            }
            let c = cursors.get_mut(key).context("游标已释放，请重新查询")?;
            ensure!(
                c.conn == id(i)? && c.database == text(i, "databaseName"),
                "游标不属于该连接"
            );
            let count = c.size.min(c.remaining);
            let mut rows = Vec::<Value>::with_capacity(count);
            let mut line = String::new();
            for _ in 0..count {
                line.clear();
                ensure!(c.rows.read_line(&mut line)? > 0, "查询结果缓存不完整");
                rows.push(serde_json::from_str(&line)?);
            }
            c.remaining -= count;
            let done = c.remaining == 0;
            c.time = Instant::now();
            if done {
                cursors.remove(key);
            }
            return Ok(
                json!({"success":true,"rows":rows,"done":done,"truncated":!done,"cursorId":(!done).then_some(key)}),
            );
        }
        "queries_release_session" => {
            let key = required(i, "sessionId")?;
            lock(&state.sessions)?.remove(key);
            lock(&state.cursors)?.retain(|_, c| c.session != key);
        }
        _ => {
            let key = required(i, "sessionId")?;
            let handle = if cmd == "queries_begin_transaction" {
                session(state, id(i)?, text(i, "databaseName"), key)?
            } else {
                lock(&state.sessions)?
                    .get(key)
                    .cloned()
                    .context("事务不存在")?
            };
            let mut s = lock(&handle)?;
            let client = s.client.clone();
            let mut db = lock(&client)?;
            if cmd == "queries_begin_transaction" {
                ensure!(s.tx.is_none(), "事务已开启");
                db.command("BEGIN")?;
                s.tx = Some((0, 0));
            } else {
                ensure!(s.tx.is_some(), "没有进行中的事务");
                db.command(if cmd == "queries_commit_transaction" {
                    "COMMIT"
                } else {
                    "ROLLBACK"
                })?;
                s.tx = None;
                s.points.clear();
            }
            return Ok(json!({"success":true,"transaction":s.view()}));
        }
    }
    Ok(ok())
}

// 编辑器的 code 已将字符串、注释遮蔽。按 UTF-16 偏移处理，保留非 ASCII 文本。
fn bind(part: &Value, params: &Value, kind: Dialect) -> Result<String> {
    let sql = required(part, "sql")?;
    if array(part, "parameters").is_empty() {
        return Ok(sql.into());
    }
    let source: Vec<_> = sql.encode_utf16().collect();
    let mask: Vec<_> = text(part, "code").encode_utf16().collect();
    ensure!(source.len() == mask.len(), "SQL 参数位置不匹配");
    let mut result = String::new();
    let (mut n, mut start) = (0, 0);
    while n < mask.len() {
        if mask[n] != 58 || (n > 0 && mask[n - 1] == 58) {
            n += 1;
            continue;
        }
        let mut end = n + 1;
        while end < mask.len()
            && (mask[end] == 95 || (mask[end] < 128 && (mask[end] as u8).is_ascii_alphanumeric()))
        {
            end += 1;
        }
        let name = String::from_utf16(&mask[n..end])?;
        if array(part, "parameters")
            .iter()
            .any(|p| p.as_str() == Some(name.as_str()))
        {
            ensure!(source[n..end] == mask[n..end], "参数与原文不匹配");
            result.push_str(&String::from_utf16(&source[start..n])?);
            result.push_str(&kind.lit(params.get(name.as_str()).context("缺少查询参数")?)?);
            start = end;
        }
        n = end;
    }
    result.push_str(&String::from_utf16(&source[start..])?);
    Ok(result)
}

pub fn execute(state: &Backend, i: &Value) -> Result<Value> {
    let conn = id(i)?;
    let name = text(i, "databaseName");
    let active = if let Some(key) = i["sessionId"].as_str().filter(|s| !s.is_empty()) {
        Some(session(state, conn, name, key)?)
    } else {
        None
    };
    let guard = active.as_ref().map(|h| lock(h)).transpose()?;
    let client = if let Some(s) = &guard {
        s.client.clone()
    } else {
        state.client(conn, name, false)?
    };
    let start = Instant::now();
    let sql = required(i, "sql")?;
    let data = {
        let mut db = lock(&client)?;
        if db.kind() == Dialect::Pg && !text(i, "schemaName").is_empty() {
            ensure!(guard.is_none(), "独立工具不可修改查询会话的模式");
            db.command(&format!(
                "SET search_path TO {}",
                Dialect::Pg.ident(required(i, "schemaName")?)
            ))?;
        }
        db.exec(sql, i["limit"].as_u64().unwrap_or(5000).min(50000) as usize)
    };
    let mut item = match data {
        Ok(d) => {
            json!({"index":1,"sql":sql,"success":true,"message":"执行成功","columns":d.names,"rows":d.objects(),"affectedRows":d.affected,"truncated":d.truncated})
        }
        Err(e) => json!({"index":1,"sql":sql,"success":false,"message":e.to_string()}),
    };
    item["durationMs"] = json!(start.elapsed().as_millis());
    item["queryCount"] = json!(1);
    item["statementResults"] = json!([item]);
    if i["historyDays"] != 0 {
        let _ = store::purge_history(&*lock(&state.db)?, i["historyDays"].as_i64().unwrap_or(30));
        let _ = store::record(state, conn, name, sql, &item);
    }
    Ok(item)
}

pub fn page(
    state: &Backend,
    conn: i64,
    database: &str,
    key: &str,
    size: usize,
    result: &mut Value,
    mut d: Data,
) -> Result<()> {
    result["affectedRows"] = json!(d.affected);
    result["cursorId"] = Value::Null;
    result["truncated"] = json!(false);
    if !d.outputs.is_empty() {
        let mut outputs = vec![];
        for data in std::mem::take(&mut d.outputs) {
            let mut out = json!({});
            page(state, conn, database, key, size, &mut out, data)?;
            outputs.push(out);
        }
        result["outputs"] = json!(outputs);
    }
    if d.names.is_empty() {
        return Ok(());
    }
    result["columns"] = json!(d.names);
    // 一次性返回的结果（包括存储过程的后续结果集）同样遵循前端分页大小。
    if d.spill.is_none() && d.rows.len() > size {
        d.stream = true;
        for row in d.rows.split_off(size) {
            d.push(row, size)?;
        }
    }
    if let Some(reader) = d.reader()? {
        let id = uuid::Uuid::new_v4().to_string();
        let mut cursors = lock(&state.cursors)?;
        // 活动标签的游标由关闭结果、会话或连接显式释放。
        ensure!(
            cursors.len() < 256,
            "打开的结果集过多，请先关闭不用的查询标签"
        );
        cursors.insert(
            id.clone(),
            Cursor {
                conn,
                database: database.to_string(),
                session: key.to_owned(),
                rows: reader,
                remaining: d.extra,
                size,
                time: Instant::now(),
            },
        );
        result["cursorId"] = json!(id);
        result["truncated"] = json!(true);
    }
    ensure!(!d.truncated, "查询结果不完整，已中止返回");
    result["rows"] = Value::Array(d.rows);
    Ok(())
}

// 仅对能唯一定位到原表的简单查询开放编辑。拒绝别名、表达式、联表与集合操作。
fn editable(db: &mut Db, sql: &str, data: &Data) -> Result<Value> {
    let pattern = regex::Regex::new(
        r#"(?i)^\s*select\s+\*\s+from\s+(?:("[^"]+"|[a-z_]\w*)\s*\.\s*)?("[^"]+"|\x60[^\x60]+\x60|[a-z_]\w*)\s*(?:(?:where|order\s+by|limit|offset)\s+[^;]+)?;?\s*$"#,
    )?;
    let captures = pattern.captures(sql).context("复杂查询")?;
    ensure!(
        !regex::Regex::new(r"(?i)\b(join|union|except|intersect|into)\b")?.is_match(sql),
        "复杂查询"
    );
    let d = db.kind();
    let clean = |s: &str| {
        if d == Dialect::Pg && !s.starts_with('"') {
            s.to_lowercase()
        } else {
            s.trim_matches(['"', '\x60']).to_owned()
        }
    };
    let name = clean(&captures[2]);
    let schema = captures.get(1).map(|s| clean(s.as_str()));
    ensure!(schema.is_none() || d == Dialect::Pg, "跨库查询");
    let schema = if d == Dialect::Pg && schema.is_none() {
        let sql = format!(
            "SELECT n.nspname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=to_regclass({})",
            d.lit(&json!(d.ident(&name)))?
        );
        Some(
            db.exec(&sql, 1)?.rows.first().context("未找到表")?[0]
                .as_str()
                .context("无模式")?
                .to_owned(),
        )
    } else {
        schema
    };
    let t = catalog::table(db, &json!({"tableName":name,"schemaName":schema}))?;
    let fields = array(&t, "columns");
    ensure!(
        t["isView"] != true
            && fields.iter().any(|f| f["primary"] == true)
            && fields.iter().all(|f| f["generated"] != true)
            && fields
                .iter()
                .map(|f| text(f, "name"))
                .eq(data.names.iter().map(String::as_str)),
        "结果只读"
    );
    Ok(
        json!({"fields":fields,"table":name,"schema":schema,"dialect":if d==Dialect::My{"mysql"}else if d==Dialect::Pg{"postgres"}else{"sqlite"}}),
    )
}
pub fn run(state: &Backend, i: &Value, events: Option<Channel<Value>>) -> Result<Value> {
    let conn = i["id"].as_i64().context("缺少连接")?;
    let key = required(i, "session")?;
    let name = text(i, "database");
    let id = required(i, "jobId")?;
    let handle = session(state, conn, name, key)?;
    let mut s = lock(&handle)?;
    let client = s.client.clone();
    let mut db = lock(&client)?;
    let job = Arc::new(Job {
        stopped: AtomicBool::new(false),
        timeout: AtomicBool::new(false),
        interrupt: Mutex::new(None),
    });
    job.arm(state, conn, &db)?;
    lock(&state.jobs)?.insert(id.to_string(), job.clone());
    let weak: Weak<Job> = Arc::downgrade(&job);
    let timeout = i["timeoutSeconds"].as_u64().unwrap_or(60).clamp(1, 3600);
    let (stop, rx) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if rx.recv_timeout(Duration::from_secs(timeout)).is_err() {
            if let Some(job) = weak.upgrade() {
                let _ = job.stop(true);
            }
        }
    });
    let result = batch(state, i, &mut s, &mut db, &job, events);
    if result.is_err() && s.tx.is_none() {
        // 清理异常中断的只读保护或批量事务，防止下次运行继承未完成的状态。
        if db.kind() == Dialect::Lite {
            let _ = db.command("PRAGMA query_only=OFF");
        }
        if i["policy"] == "atomic" || i["readOnly"] == true || i["plan"] == true {
            let _ = db.command("ROLLBACK");
        }
    }
    s.used = Instant::now();
    let _ = stop.send(());
    *lock(&job.interrupt)? = None;
    lock(&state.jobs)?.remove(id);
    drop(db);
    drop(s);
    if let Ok(out) = &result {
        if i["historyDays"] != 0 {
            let _ =
                store::purge_history(&*lock(&state.db)?, i["historyDays"].as_i64().unwrap_or(30));
            let _ = store::record(state, conn, name, text(i, "source"), out);
        }
    }
    result
}

fn batch(
    state: &Backend,
    i: &Value,
    s: &mut Session,
    db: &mut Db,
    job: &Job,
    events: Option<Channel<Value>>,
) -> Result<Value> {
    let now = chrono::Utc::now().to_rfc3339();
    let start = Instant::now();
    let parts = array(i, "parts");
    ensure!(!parts.is_empty(), "请输入有效 SQL");
    let size = i["size"].as_u64().unwrap_or(1000).clamp(1, 5000) as usize;
    let atomic = i["policy"] == "atomic";
    let profile = i["plan"] == "profile";
    let plan = profile || i["plan"] == true;
    let read = i["readOnly"] == true || plan;
    if plan {
        ensure!(
            parts.len() == 1 && parts[0]["kind"] == "SELECT",
            "只支持单条 SELECT 的执行计划"
        );
        ensure!(s.tx.is_none(), "请先结束当前事务，再获取只读执行计划");
    }
    let mut items = parts.to_vec();
    let before = s.tx;
    let dialect = db.kind();
    let guard = read && before.is_none();
    ensure!(
        !(read
            && before.is_some()
            && parts
                .iter()
                .any(|p| p["write"] == true || p["control"] == true)),
        "只读模式下无法修改当前事务"
    );
    if atomic {
        ensure!(
            !parts
                .iter()
                .any(|p| p["control"] == true || p["kind"] == "USE"),
            "事务批次不能包含事务控制或切库语句"
        );
        if dialect == Dialect::My {
            ensure!(
                parts.iter().all(|p| matches!(
                    text(p, "kind"),
                    "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "REPLACE"
                )),
                "MySQL 原子批次仅支持查询及数据修改"
            );
        }
    }
    if read {
        ensure!(
            !parts
                .iter()
                .any(|p| p["write"] == true || p["control"] == true),
            "只读模式禁止写入或事务控制"
        );
    }
    let nested = before.is_some() && atomic;
    if guard {
        db.command(match dialect {
            Dialect::My => "START TRANSACTION READ ONLY",
            Dialect::Pg => "BEGIN READ ONLY",
            Dialect::Lite => "PRAGMA query_only=ON",
        })?;
    } else if atomic {
        db.command(if nested {
            "SAVEPOINT nexora_batch"
        } else {
            "BEGIN"
        })?;
    }
    let mut failure = None;
    let mut stopped = false;
    for (n, part) in items.iter_mut().enumerate() {
        part["index"] = json!(n + 1);
        part["database"] = json!(s.database);
        if stopped {
            part["status"] = json!("skipped");
            part["message"] = json!("未执行");
            continue;
        }
        let tick = Instant::now();
        if let Some(ch) = &events {
            let _ = ch.send(json!({"index":n+1,"total":parts.len()}));
        }
        let outcome = (|| -> Result<Data> {
            ensure!(!job.stopped.load(Ordering::Acquire), "已取消执行");
            let sql = bind(part, &i["params"], dialect)?;
            let kind = text(part, "kind");
            ensure!(kind != "USE", "请通过数据库下拉框切换数据库");
            if matches!(kind, "BEGIN" | "START") {
                ensure!(s.tx.is_none(), "已有未结束的事务");
            }
            if s.tx.is_some() && dialect == Dialect::My {
                ensure!(
                    !matches!(kind, "CREATE" | "DROP" | "ALTER" | "TRUNCATE" | "RENAME"),
                    "此操作会隐式提交事务，请先结束事务"
                );
            }
            let out = if plan {
                let prefix = match (dialect, profile) {
                    (Dialect::Lite, _) => "EXPLAIN QUERY PLAN",
                    (_, true) => "EXPLAIN ANALYZE",
                    _ => "EXPLAIN",
                };
                db.stream(&format!("{prefix} {sql}"), size)?
            } else {
                db.stream(&sql, size)?
            };
            if let Some(expected) = part["expected"].as_u64() {
                ensure!(out.affected == expected, "受影响行数已变化，已停止提交");
            }
            let code = text(part, "code").trim().to_ascii_uppercase();
            let point = sql
                .trim()
                .trim_end_matches(';')
                .split_whitespace()
                .last()
                .unwrap_or("")
                .to_ascii_lowercase();
            match kind {
                "BEGIN" | "START" => {
                    s.tx = Some((0, 0));
                    s.points.clear()
                }
                "COMMIT" | "END" => {
                    s.tx = None;
                    s.points.clear()
                }
                "ROLLBACK" if !code.split_whitespace().any(|w| w == "TO") => {
                    s.tx = None;
                    s.points.clear()
                }
                "SAVEPOINT" => {
                    let (n, changes) = *s.tx.get_or_insert((0, 0));
                    if dialect == Dialect::My {
                        s.points.retain(|p| p.0 != point);
                    }
                    s.points.push((point, n, changes));
                }
                "RELEASE" | "ROLLBACK" => {
                    if let Some(k) = s.points.iter().rposition(|p| p.0 == point) {
                        if kind == "ROLLBACK" {
                            s.tx = Some((s.points[k].1, s.points[k].2));
                            s.points.truncate(k + 1);
                        } else if dialect == Dialect::My {
                            s.points.remove(k);
                        } else {
                            s.points.truncate(k);
                        }
                    }
                    if let Db::Lite(c) = db {
                        if c.is_autocommit() {
                            s.tx = None;
                        }
                    }
                }
                _ => {
                    if let Some((count, changes)) = &mut s.tx {
                        *count += 1;
                        *changes += out.affected;
                    }
                }
            }
            if plan {
                part["plan"] = i["plan"].clone();
                part["sqlitePlan"] = json!(dialect == Dialect::Lite);
                if profile && dialect == Dialect::Lite {
                    let Db::Lite(client) = db else { unreachable!() };
                    let mut stmt = client.prepare(&sql)?;
                    ensure!(stmt.readonly(), "实测仅允许只读查询");
                    let started = Instant::now();
                    let mut rows = stmt.query([])?;
                    let mut count = 0u64;
                    while rows.next()?.is_some() {
                        count += 1;
                    }
                    part["profile"] =
                        json!({"count":count,"durationMs":started.elapsed().as_millis()});
                }
            }
            Ok(out)
        })();
        part["durationMs"] = json!(tick.elapsed().as_millis());
        match outcome {
            Ok(d) => {
                part["status"] = json!("success");
                part["success"] = json!(true);
                part["message"] = json!(if d.names.is_empty() {
                    format!("影响 {} 行", d.affected)
                } else {
                    format!("返回 {} 行", d.rows.len() + d.extra)
                });
                if !plan && part["kind"] == "SELECT" {
                    if let Ok(meta) = editable(db, text(part, "sql"), &d) {
                        part["fields"] = meta["fields"].clone();
                        part["editable"] = meta;
                    }
                }
                page(
                    state,
                    s.conn,
                    &s.database,
                    text(i, "session"),
                    size,
                    part,
                    d,
                )?;
            }
            Err(e) => {
                let timed = job.timeout.load(Ordering::Acquire);
                let cancelled = job.stopped.load(Ordering::Acquire);
                let message = if timed {
                    "执行超时".into()
                } else if cancelled {
                    "已取消执行".into()
                } else {
                    e.to_string()
                };
                part["status"] = json!(if timed {
                    "timeout"
                } else if cancelled {
                    "cancelled"
                } else {
                    "failed"
                });
                part["success"] = json!(false);
                part["message"] = json!(message);
                part["error"] = json!({"message":message});
                failure = Some(message);
                stopped = i["policy"] != "continue" || cancelled || part["control"] == true;
            }
        }
    }
    if guard {
        db.command(if dialect == Dialect::Lite {
            "PRAGMA query_only=OFF"
        } else {
            "ROLLBACK"
        })?;
    } else if atomic {
        if failure.is_some() {
            db.command(if nested {
                "ROLLBACK TO SAVEPOINT nexora_batch"
            } else {
                "ROLLBACK"
            })?;
            if nested {
                db.command("RELEASE SAVEPOINT nexora_batch")?;
            }
            s.tx = before;
            for p in &mut items {
                if p["success"] == true && p["write"] == true {
                    p["status"] = json!("rolledback");
                }
            }
        } else {
            db.command(if nested {
                "RELEASE SAVEPOINT nexora_batch"
            } else {
                "COMMIT"
            })?;
        }
    }
    let success = items.iter().filter(|p| p["status"] == "success").count();
    let errors = items.iter().filter(|p| p.get("error").is_some()).count();
    let status = if failure.is_none() {
        "success"
    } else if atomic {
        "rolledback"
    } else if job.timeout.load(Ordering::Acquire) {
        "timeout"
    } else if job.stopped.load(Ordering::Acquire) {
        "cancelled"
    } else if success > 0 {
        "partial"
    } else {
        "failed"
    };
    Ok(
        json!({"jobId":i["jobId"],"startTime":now,"durationMs":start.elapsed().as_millis(),"currentDatabase":s.database,
        "success":failure.is_none(),"status":status,"source":i["source"],"transaction":s.view(),
        "successCount":success,"queryCount":parts.len(),"errorCount":errors,"statementResults":items,
        "message":failure.unwrap_or_else(||"执行成功".into())}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cursor_past_50k() -> Result<()> {
        let state = Backend::new(Connection::open_in_memory()?);
        let mut db = Db::Lite(Connection::open_in_memory()?);
        let data=db.stream("WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<50123) SELECT n FROM t",500)?;
        let s = Session {
            conn: 1,
            database: "main".into(),
            client: Arc::new(Mutex::new(db)),
            used: Instant::now(),
            tx: None,
            points: vec![],
        };
        let mut result = json!({});
        page(&state, s.conn, &s.database, "s", 500, &mut result, data)?;
        let mut count = 0;
        loop {
            for row in array(&result, "rows") {
                count += 1;
                assert_eq!(row[0], count);
            }
            if result["cursorId"].is_null() {
                break;
            }
            result = control(
                &state,
                "queries_fetch_more",
                &json!({"cursorId":result["cursorId"],"connectionId":1,"databaseName":"main"}),
            )?;
        }
        assert_eq!(count, 50123);
        assert!(lock(&state.cursors)?.is_empty());
        Ok(())
    }
}

pub fn start_cleanup(state: Weak<Backend>) {
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            std::thread::sleep(Duration::from_secs(30));
            let Some(state) = state.upgrade() else { break };
            if let Ok(mut sessions) = state.sessions.try_lock() {
                sessions.retain(|_, handle| {
                    if Arc::strong_count(handle) > 1 {
                        return true;
                    }
                    let Ok(s) = handle.try_lock() else {
                        return true;
                    };
                    let timeout = state
                        .options(s.conn)
                        .ok()
                        .and_then(|o| o["idleTimeout"].as_u64())
                        .unwrap_or(0);
                    s.tx.is_some()
                        || timeout == 0
                        || s.used.elapsed() < Duration::from_secs(timeout * 60)
                });
            }
            if let Some(days) = state
                .options(0)
                .ok()
                .and_then(|o| o["historyDays"].as_i64())
            {
                if days > 0
                    && last.is_none_or(|v: Instant| v.elapsed() >= Duration::from_secs(3600))
                {
                    if let Ok(db) = state.db.try_lock() {
                        if store::purge_history(&db, days).is_ok() {
                            last = Some(Instant::now());
                        }
                    }
                }
            }
        }
    });
}
