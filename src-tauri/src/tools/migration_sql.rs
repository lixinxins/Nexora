// 将操作绑定到当前失败的语句和原连接。点击“执行”只执行该语句，继续由下一条独立指令触发。
use super::*;
use engine::Dialect::*;
use std::cell::{Cell, RefCell};
use std::sync::mpsc;
use transfer::rows;

pub(crate) struct PendingDecision {
    id: String,
    pub(super) phase: &'static str,
    tx: mpsc::SyncSender<Value>,
}

pub(crate) fn decide(state: &Backend, i: &Value) -> Result<Value> {
    let key = required(i, "taskId")?;
    if text(i, "decision") == "pause" {
        lock(&state.transfer_pauses)?
            .get(key)
            .context("任务未运行")?
            .store(true, Ordering::Release);
        return Ok(ok());
    }
    let mut pending = lock(&state.decisions)?;
    let request = pending.get(key).context("任务已结束等待")?;
    let action = required(i, "decision")?;
    if i.get("decisionId").is_some() || matches!(action, "runSql" | "continueSql") {
        ensure!(
            text(i, "decisionId") == request.id,
            "等待状态已变化，请核对当前语句"
        );
    }
    let allowed = match request.phase {
        "paused" => action == "resume",
        "conflict" => matches!(
            action,
            "skipDuplicates" | "updateDuplicates" | "skip" | "reconfigure"
        ),
        "value" => matches!(action, "correct" | "skip" | "reconfigure"),
        "done" => matches!(action, "continueSql" | "reconfigure"),
        "edit" => matches!(action, "runSql" | "skip" | "reconfigure"),
        _ => matches!(action, "retry" | "skip" | "reconfigure"),
    };
    ensure!(allowed, "当前任务不支持该操作");
    if action == "correct" {
        ensure!(
            i["value"].is_string() && text(i, "value").len() <= 1024 * 1024,
            "修正值超过 1 MiB"
        );
    }
    if action == "runSql" {
        ensure!(
            required(i, "sql")?.len() <= 8 * 1024 * 1024,
            "单条 SQL 超过 8 MiB，请使用参数模式或减小批次"
        );
    }
    request
        .tx
        .try_send(json!({"action":action,"sql":i["sql"],"literal":i["literal"],"value":i["value"]}))
        .context("操作未送达")?;
    pending.remove(key);
    Ok(json!({"success":true,"accepted":true}))
}

impl Job<'_> {
    fn audit(&self, message: &str) {
        if let Ok(mut entry) = self.entry.lock() {
            let line = format!("{} · {message}", text(&entry, "currentTable"));
            if let Err(e) = self.log_line(&line) {
                entry["logWarning"] = json!(e.to_string());
            }
        }
    }
    pub(super) fn ask(&self, phase: &'static str, mut event: Value) -> Result<Value> {
        self.check()?;
        let sender = self.events.as_ref().context("任务窗口已关闭")?;
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::sync_channel(1);
        event["decisionId"] = json!(id);
        event["waiting"] = json!(true);
        event["waitStarted"] = json!(chrono::Utc::now().timestamp_millis());
        event["sqlPhase"] = json!(phase);
        lock(&self.state.decisions)?.insert(self.key.clone(), PendingDecision { id, phase, tx });
        let phase_label = match phase {
            "paused" => "已在提交边界暂停",
            "conflict" => "发现重复主键，等待处理",
            "edit" => "SQL 失败，等待修正",
            "done" => "修正的 SQL 已执行，等待继续",
            "value" => "字段转换失败，等待修正",
            _ => "当前表未完成，等待处理",
        };
        self.audit(phase_label);
        let sent = sender.send(event).is_ok();
        let result = loop {
            if !sent {
                break None;
            }
            if self.check().is_err() {
                break None;
            }
            match rx.recv_timeout(std::time::Duration::from_millis(150)) {
                Ok(choice) => break Some(choice),
                Err(mpsc::RecvTimeoutError::Disconnected) => break None,
                Err(mpsc::RecvTimeoutError::Timeout) => (),
            }
        };
        lock(&self.state.decisions)?.remove(&self.key);
        let _ = sender.send(json!({"waiting":false,"decisionId":null,"sqlPhase":null,
            "literalSql":null,"originalSql":null,"value":null,"waitStarted":null,"message":"正在处理操作"}));
        if result.is_none() && self.check().is_ok() {
            self.stop.store(true, Ordering::Release);
        }
        self.check()?;
        let response = result.context("任务窗口已关闭")?;
        self.audit(match text(&response, "action") {
            "skip" => "跳过当前表",
            "retry" => "重试当前表",
            "reconfigure" => "返回修改配置",
            "updateDuplicates" => "按主键更新已有行",
            "skipDuplicates" => "保留已有行",
            "correct" => "重新转换字段",
            "runSql" => "执行修正后的 SQL",
            _ => "继续迁移",
        });
        Ok(response)
    }
}

#[derive(Debug)]
pub(super) struct Handled(pub bool);
impl std::error::Error for Handled {}
impl std::fmt::Display for Handled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.0 {
            "已选择修改配置"
        } else {
            "已跳过当前表"
        })
    }
}

pub(super) struct Execution<'a> {
    job: &'a Job<'a>,
    pause: bool,
    table_only: Cell<bool>,
    endpoints: [(i64, u64); 2],
    last: RefCell<(String, String)>,
}

struct Statement<'a> {
    sql: &'a str,
    side: &'static str,
    prefix: &'a str,
    context: &'a str,
    persistent: bool,
}

impl<'a> Execution<'a> {
    pub(super) fn new(job: &'a Job<'a>, pause: bool, endpoints: [(i64, u64); 2]) -> Self {
        Self {
            job,
            pause: pause && job.events.is_some(),
            table_only: Cell::new(false),
            endpoints,
            last: Default::default(),
        }
    }
    pub(super) fn check_connections(&self) -> Result<()> {
        self.job.check()?;
        for (id, generation) in self.endpoints {
            ensure!(
                self.job.state.pool.generation(id)? == generation,
                "等待期间连接已更改，请重新检查迁移配置"
            );
        }
        Ok(())
    }
    pub(super) fn show(&self, side: &str, sql: &str) {
        if let Some(events) = &self.job.events {
            let mut last = self.last.borrow_mut();
            if last.0 == side && last.1 == sql {
                return;
            }
            last.0 = side.to_owned();
            last.1 = sql.to_owned();
            let _ = events
                .send(json!({"sqlSide":side,"currentSql":sql,"sqlContext":null,"sqlPhase":null}));
        }
    }
    pub(super) fn transaction(&self, sql: &str) {
        self.show("target", sql);
    }

    fn repair<T>(
        &self,
        stmt: Statement<'_>,
        mut err: anyhow::Error,
        expanded: Option<String>,
        mut execute: impl FnMut(&str, bool) -> Result<(T, String)>,
    ) -> Result<T> {
        if !self.pause || self.job.check().is_err() || err.is::<transfer::Uncertain>() {
            return Err(err);
        }
        let mut draft = stmt.sql.to_string();
        let mut literal = false;
        loop {
            let response=self.job.ask("edit",json!({
                "currentSql":draft,"originalSql":stmt.sql,"literalSql":expanded,"literal":literal,
                "sqlContext":stmt.context,"sqlSide":stmt.side,"persistent":stmt.persistent,"canRetry":false,
                "message":format!("{} · {err:#}",stmt.context)
            }))?;
            match text(&response, "action") {
                "skip" => return Err(err.context(Handled(false))),
                "reconfigure" => return Err(err.context(Handled(true))),
                "runSql" => (),
                _ => bail!("操作已失效"),
            }
            self.check_connections()?;
            draft = required(&response, "sql")?.trim().to_owned();
            literal = response["literal"] == true && expanded.is_some();
            self.show(stmt.side, &draft);
            if let Some(events) = &self.job.events {
                let _ = events.send(
                    json!({"message":"正在执行当前 SQL","currentSql":draft,"sqlSide":stmt.side}),
                );
            }
            let attempt = (|| {
                let command = draft.trim_end_matches(';').trim_end();
                let rest = command
                    .strip_prefix(stmt.prefix)
                    .with_context(|| format!("请保留语句开头及操作对象 {}", stmt.prefix))?;
                ensure!(
                    rest.is_empty()
                        || rest.starts_with(char::is_whitespace)
                        || rest.starts_with('('),
                    "请保留原操作对象"
                );
                ensure!(!rest.trim_start().starts_with('.'), "请保留原操作对象");
                execute(command, literal)
            })();
            match attempt {
                Ok((out, summary)) => {
                    let answer=self.job.ask("done",json!({"message":summary, "sqlContext":stmt.context,
                        "sqlSide":stmt.side,"currentSql":draft,"persistent":stmt.persistent,"canRetry":false}))?;
                    if answer["action"] == "reconfigure" {
                        return Err(Handled(true).into());
                    }
                    self.check_connections()?;
                    return Ok(out);
                }
                Err(e) if e.is::<transfer::Uncertain>() || e.is::<UnsafeRetry>() => return Err(e),
                Err(e) => err = e,
            }
        }
    }

    // 只有事务内的目标语句使用保存点。MySQL 建表会隐式提交，必须在数据事务前处理。
    fn attempt<T>(
        &self,
        db: &mut Db,
        persistent: bool,
        run: impl FnOnce(&mut Db) -> Result<T>,
    ) -> Result<T> {
        self.job.check()?;
        if persistent || !self.pause {
            return run(db);
        }
        if self.table_only.get() {
            return run(db).context(UnsafeRetry);
        }
        if let Err(error) = db.command("SAVEPOINT nx_transfer_stmt") {
            // 部分 MySQL 兼容服务没有启用保存点，退回整表事务，不能原地重放出错语句。
            if db.kind() == My && error.downcast_ref::<mysql::Error>().is_some_and(|e| {
                matches!(e,mysql::Error::MySqlError(server) if matches!(server.code,1064|1235) ||
                    server.message.to_ascii_lowercase().contains("savepoint"))
            }) {
                self.table_only.set(true);
                self.job
                    .progress("目标库不支持保存点，写入失败将回滚当前表", 0, 0, true)?;
                return run(db).context(UnsafeRetry);
            }
            return Err(error.context("无法建立传输保存点").context(UnsafeRetry));
        }
        let outcome = run(db);
        let outcome =
            outcome.map_err(
                |error| match db.command("ROLLBACK TO SAVEPOINT nx_transfer_stmt") {
                    Ok(()) => error,
                    Err(rollback) => error
                        .context(format!("无法回到保存点 · {rollback:#}"))
                        .context(UnsafeRetry),
                },
            );
        if outcome.as_ref().is_err_and(|e| e.is::<UnsafeRetry>()) {
            return outcome;
        }
        db.command("RELEASE SAVEPOINT nx_transfer_stmt")
            .context(UnsafeRetry)?;
        outcome
    }

    pub(super) fn conflict(&self, table: &str, count: usize) -> Result<String> {
        let message = format!("{table} 有 {count} 行主键已存在，请选择如何处理重复行");
        ensure!(self.pause, "{message}");
        let answer = self
            .job
            .ask("conflict", json!({"message":message,"canRetry":false}))?;
        self.check_connections()?;
        Ok(match text(&answer, "action") {
            "skipDuplicates" => "skip",
            "updateDuplicates" => "update",
            "reconfigure" => return Err(Handled(true).into()),
            _ => return Err(Handled(false).into()),
        }
        .to_owned())
    }

    pub(super) fn correct(
        &self,
        original: &Value,
        mut error: anyhow::Error,
        mut convert: impl FnMut(&Value) -> Result<Value>,
    ) -> Result<Value> {
        if !self.pause || original.is_object() || original.to_string().len() > 1024 * 1024 {
            return Err(error);
        }
        let mut value = original.to_string();
        loop {
            let response = self.job.ask(
                "value",
                json!({"message":format!("{error:#}"),"value":value,"canRetry":false}),
            )?;
            match text(&response, "action") {
                "correct" => (),
                "reconfigure" => return Err(error.context(Handled(true))),
                _ => return Err(error.context(Handled(false))),
            }
            self.check_connections()?;
            value = text(&response, "value").to_owned();
            let result = (|| -> Result<Value> {
                let v: Value = serde_json::from_str(&value)
                    .context("请输入 JSON 字符串、数字、布尔值或 null")?;
                ensure!(!v.is_array() && !v.is_object(), "不能输入数组或对象");
                convert(&v)
            })();
            match result {
                Ok(v) => return Ok(v),
                Err(e) => error = e,
            }
        }
    }
    pub(super) fn command(
        &self,
        db: &mut Db,
        sql: &str,
        prefix: &str,
        context: &str,
        mut created: Option<&mut bool>,
    ) -> Result<u64> {
        let persistent = created.is_some();
        let stmt = Statement {
            sql,
            side: "target",
            prefix,
            context,
            persistent,
        };
        self.show("target", sql);
        let mut run = |query: &str, edited: bool| {
            if edited {
                single(query, db.kind())?;
                if sql.starts_with("UPDATE ") && db.kind() != My {
                    let (_, scope) = sql.rsplit_once(" FROM ").context("缺少合并条件")?;
                    ensure!(
                        query.ends_with(&format!(" FROM {scope}")),
                        "请保留原有的合并范围和主键匹配条件"
                    );
                }
                if sql.starts_with("INSERT INTO ") {
                    let (_, scope) = sql
                        .split_once(" WHERE NOT EXISTS ")
                        .context("缺少新增条件")?;
                    ensure!(
                        query.ends_with(&format!(" WHERE NOT EXISTS {scope}")),
                        "请保留原有的主键去重条件"
                    );
                }
            }
            self.attempt(db, persistent, |db| {
                let affected = if edited {
                    db.execute_bound(query, &[], &[])?
                } else {
                    let n = db.exec(query, 0)?.affected;
                    if (sql.starts_with("INSERT ") || sql.starts_with("UPDATE "))
                        && let Db::My(c) = db
                    {
                        engine::check_mysql_warnings(c)?;
                    }
                    n
                };
                if let Some(flag) = created.as_deref_mut() {
                    *flag = true;
                }
                Ok(affected)
            })
        };
        match run(sql, false) {
            Ok(n) => Ok(n),
            Err(e) if e.is::<UnsafeRetry>() => Err(e),
            Err(e) => self.repair(stmt, e, None, |query, _| {
                let n = run(query, true)?;
                Ok((n, format!("执行成功 · 影响 {n} 行")))
            }),
        }
    }

    pub(super) fn insert(
        &self,
        db: &mut Db,
        table: &str,
        names: &[String],
        fields: &[&Value],
        batch: &[Vec<Value>],
        first: usize,
    ) -> Result<u64> {
        let d = db.kind();
        let sql = engine::insert_sql(d, table, names, fields, batch.len());
        let context = format!(
            "写入 {table} · 源结果第 {first}–{} 行",
            first + batch.len() - 1
        );
        self.show("target", &sql);
        let run = |db: &mut Db, query: &str, literal: bool| {
            self.attempt(db, false, |db| {
                let n = if literal {
                    db.execute_bound(query, &[], &[])?
                } else {
                    db.execute_bound(query, fields, batch)?
                };
                ensure!(
                    n == batch.len() as u64,
                    "本批应写入 {} 行，实际写入 {n} 行，已撤销本次写入",
                    batch.len()
                );
                Ok(n)
            })
        };
        match run(db, &sql, false) {
            Ok(n) => Ok(n),
            Err(e) if !self.pause || e.is::<UnsafeRetry>() => Err(e),
            Err(e) => {
                let expanded = literal_sql(d, &sql, batch);
                let prefix = format!("INSERT INTO {table}");
                let stmt = Statement {
                    sql: &sql,
                    side: "target",
                    prefix: &prefix,
                    context: &context,
                    persistent: false,
                };
                self.repair(stmt, e, expanded, |query, literal| {
                    single(query, d)?;
                    let n = run(db, query, literal)?;
                    Ok((n, format!("本批写入成功 · {n} 行")))
                })
            }
        }
    }

    // 编辑后的 SELECT 只运行一次。暂存结果，等待用户确认后再交给原写入流程。
    fn repair_select(
        &self,
        db: &mut Db,
        step: &Value,
        batch: usize,
        e: anyhow::Error,
    ) -> Result<engine::Data> {
        let sql = required(step, "sql")?;
        let stmt = Statement {
            sql,
            side: "source",
            prefix: "SELECT",
            context: "读取源表",
            persistent: false,
        };
        self.repair(stmt, e, None, |query, _| {
            single(query, db.kind())?;
            let names = array(step, "mapping")
                .iter()
                .map(|m| text(m, "source"))
                .collect::<Vec<_>>();
            check_select(db, query, &names)?;
            if db.kind() != Lite {
                db.command("START TRANSACTION READ ONLY")?;
            }
            let out = rows::cache(db, query, batch, || self.job.check());
            if db.kind() != Lite {
                db.command("ROLLBACK").context(UnsafeRetry)?;
            }
            let data = out?;
            let count = data.rows.len() + data.extra;
            Ok((
                data,
                format!("查询成功 · 已缓存 {count} 行，继续后写入目标库"),
            ))
        })
    }
    pub(super) fn cache(
        &self,
        db: &mut Db,
        step: &Value,
        batch: usize,
        snapshot: bool,
    ) -> Result<engine::Data> {
        let sql = required(step, "sql")?;
        self.show("source", sql);
        let mut read = 0;
        let mut last = std::time::Instant::now();
        let out = rows::cache(db, sql, batch, || {
            self.job.check()?;
            read += 1;
            if last.elapsed().as_millis() >= 150 {
                if let Some(sender) = &self.job.events {
                    let _ = sender
                        .send(json!({"readRows":read,"current":read,"total":0,"unit":"rows"}));
                }
                last = std::time::Instant::now();
            }
            Ok(())
        });
        if snapshot || !step["segment"].is_null() {
            return out;
        }
        out.or_else(|e| self.repair_select(db, step, batch, e))
    }
    pub(super) fn visit(
        &self,
        db: &mut Db,
        step: &Value,
        batch: usize,
        snapshot: bool,
        consume: &mut dyn FnMut(&Value) -> Result<()>,
    ) -> Result<()> {
        let sql = required(step, "sql")?;
        self.show("source", sql);
        let mut started = false;
        let result = db.visit(sql, &mut |row| {
            started = true;
            consume(row)
        });
        match result {
            Err(e) if !started && !snapshot && step["segment"].is_null() => {
                self.repair_select(db, step, batch, e)?.each(consume)
            }
            other => other,
        }
    }
}

#[derive(Debug)]
struct UnsafeRetry;
impl std::fmt::Display for UnsafeRetry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("语句状态无法确认，需回滚当前表")
    }
}

fn single(sql: &str, d: Dialect) -> Result<()> {
    let parts = transfer::statements(sql, d)?;
    ensure!(
        parts.len() == 1 && parts[0].0 == sql,
        "一次只能修正一条 SQL，不能附加其他语句"
    );
    Ok(())
}

fn check_select(db: &mut Db, sql: &str, names: &[&str]) -> Result<()> {
    use mysql::prelude::Queryable;
    let columns: Vec<String> = match db {
        Db::My(c) => {
            ensure!(
                !regex::Regex::new(r"(?i)\bINTO\b")?.is_match(sql),
                "源端不允许 SELECT INTO"
            );
            c.prep(sql)?
                .columns()
                .iter()
                .map(|f| f.name_str().into_owned())
                .collect()
        }
        Db::Pg(c, _) => c
            .prepare(sql)?
            .columns()
            .iter()
            .map(|f| f.name().to_owned())
            .collect(),
        Db::Lite(c) => {
            let s = c.prepare(sql)?;
            ensure!(s.readonly(), "源端只允许只读查询");
            s.column_names().into_iter().map(str::to_owned).collect()
        }
    };
    ensure!(
        columns == names,
        "请保持源字段名称和顺序，转换表达式请用 AS 指定原列名"
    );
    Ok(())
}

// 数据只在当前失败批次的临时编辑区显示，不写入任务配置和 SQL 历史。
fn literal_sql(d: Dialect, sql: &str, batch: &[Vec<Value>]) -> Option<String> {
    let mut out = sql.rsplit_once(" VALUES ")?.0.to_owned();
    out.push_str(" VALUES\n");
    for (i, row) in batch.iter().enumerate() {
        if i > 0 {
            out.push_str(",\n");
        }
        out.push('(');
        for (n, v) in row.iter().enumerate() {
            if n > 0 {
                out.push_str(", ");
            }
            if v.as_str().is_some_and(|s| s.len() > 1024 * 1024)
                || v["size"].as_u64().is_some_and(|s| s > 1024 * 1024)
            {
                return None;
            }
            if d == My
                && let Some(s) = v.as_str()
                && !s.contains(['\0', '\\'])
            {
                out.push_str(&format!("'{}'", s.replace('\'', "''")));
            } else {
                out.push_str(&d.lit(v).ok()?);
            }
            if out.len() > 4 * 1024 * 1024 {
                return None;
            }
        }
        out.push(')');
    }
    Some(out)
}
