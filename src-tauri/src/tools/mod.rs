use crate::*;
use engine::{Db, Dialect};
use rusqlite::params;
use std::sync::atomic::{AtomicBool, Ordering};
pub mod data;
mod generated;
mod migrate;
mod migration_sql;
mod recovery;
pub(crate) use migration_sql::{PendingDecision, decide};
mod native;
mod structure;
mod watch;

pub(super) fn client(state: &Backend, location: &Value) -> Result<pool::Handle> {
    state.client(id(location)?, required(location, "databaseName")?, false)
}
fn save(state: &Backend, kind: &str, key: &str, item: &Value) -> Result<()> {
    let db = lock(&state.db)?;
    save_record(&db, kind, key, item)
}
fn save_record(db: &Connection, kind: &str, key: &str, item: &Value) -> Result<()> {
    fn valid(v: &Value) -> bool {
        match v {
            Value::Object(o) => o.iter().all(|(k, v)| {
                !matches!(
                    k.to_ascii_lowercase().as_str(),
                    "password" | "sshpassword" | "passphrase" | "privatekey" | "secret" | "runtime"
                ) && valid(v)
            }),
            Value::Array(a) => a.iter().all(valid),
            _ => true,
        }
    }
    ensure!(valid(item), "任务配置不可包含连接凭据");
    let s = item.to_string();
    ensure!(s.len() <= 8 * 1024 * 1024, "配置过大，请缩小范围");
    db.execute(
        "INSERT OR REPLACE INTO nexora_tools(kind,id,payload) VALUES (?1,?2,?3)",
        params![kind, key, s],
    )?;
    if kind == "job" && item["status"] != "running" {
        db.execute("DELETE FROM nexora_tools WHERE kind='job' AND rowid IN (SELECT rowid FROM nexora_tools WHERE kind='job' AND json_extract(payload,'$.status') NOT IN ('running','queued','cancelling') ORDER BY rowid DESC LIMIT -1 OFFSET 500)",[])?;
        if db.changes() > 0 {
            db.execute("DELETE FROM nexora_transfer_logs WHERE job_id NOT IN (SELECT id FROM nexora_tools WHERE kind='job')", [])?;
        }
    }
    Ok(())
}
fn records(state: &Backend, i: &Value) -> Result<Value> {
    let kind = required(i, "kind")?;
    ensure!(
        matches!(kind, "job" | "template" | "layout" | "version" | "draft"),
        "未知配置类别"
    );
    match text(i, "op") {
        "logs" if kind == "job" => {
            let db = lock(&state.db)?;
            let mut stmt=db.prepare("SELECT message FROM nexora_transfer_logs WHERE job_id=?1 ORDER BY seq DESC LIMIT 501 OFFSET ?2")?;
            let mut rows = stmt
                .query_map(
                    params![
                        required(i, "key")?,
                        i["offset"].as_i64().unwrap_or(0).max(0)
                    ],
                    |r| r.get::<_, String>(0),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let more = rows.len() > 500;
            rows.truncate(500);
            rows.reverse();
            return Ok(json!({"success":true,"items":rows,"more":more}));
        }
        "list" => {
            let db = lock(&state.db)?;
            let items = store::rows(
                &db,
                "SELECT payload FROM nexora_tools WHERE kind=?1 AND (?2='' OR json_extract(payload,'$.scope')=?2) ORDER BY rowid DESC LIMIT ?3 OFFSET ?4",
                params![
                    kind,
                    text(i, "scope"),
                    i["limit"].as_i64().unwrap_or(100).clamp(1, 500),
                    i["offset"].as_i64().unwrap_or(0).max(0)
                ],
            )?;
            return Ok(json!({"success":true,"items":items}));
        }
        "delete" => {
            let db = lock(&state.db)?;
            db.execute("DELETE FROM nexora_tools WHERE kind=? AND id=? AND coalesce(json_extract(payload,'$.status'),'') NOT IN ('running','queued','cancelling')",params![kind,required(i,"key")?])?;
            if kind == "job" && db.changes() > 0 {
                db.execute(
                    "DELETE FROM nexora_transfer_logs WHERE job_id=?1",
                    [required(i, "key")?],
                )?;
            }
        }
        "save" => {
            let item = &i["item"];
            save(state, kind, required(item, "id")?, item)?;
        }
        _ => bail!("无效的保存操作"),
    }
    Ok(ok())
}

struct Job<'a> {
    state: &'a Backend,
    key: String,
    events: Option<Channel<Value>>,
    stop: Arc<AtomicBool>,
    entry: Mutex<Value>,
    started: std::time::Instant,
    timeout: u64,
}
impl Job<'_> {
    fn check(&self) -> Result<()> {
        ensure!(!self.stop.load(Ordering::Acquire), "任务已取消");
        ensure!(
            self.timeout == 0 || self.started.elapsed().as_secs() < self.timeout,
            "任务已超时"
        );
        Ok(())
    }
    fn log_line(&self, message: &str) -> Result<()> {
        lock(&self.state.db)?.execute(
            "INSERT INTO nexora_transfer_logs(job_id,message) VALUES (?1,?2)",
            params![self.key, message],
        )?;
        Ok(())
    }
    fn progress(&self, message: &str, current: usize, total: usize, log: bool) -> Result<()> {
        self.progress_in(message, current, total, log, "")
    }
    fn progress_in(
        &self,
        message: &str,
        current: usize,
        total: usize,
        log: bool,
        unit: &str,
    ) -> Result<()> {
        let event =
            json!({"message":message,"current":current,"total":total,"log":log,"unit":unit});
        if let Some(sender) = &self.events {
            let _ = sender.send(event);
        }
        if log {
            let mut entry = lock(&self.entry)?;
            let logs = entry["logs"].as_array_mut().unwrap();
            if logs.len() >= 200 {
                logs.remove(0);
            }
            logs.push(json!(message));
            entry["message"] = json!(message);
            if entry["mode"] == "transfer" {
                if let Err(e) = self.log_line(message) {
                    entry["logWarning"] = json!(e.to_string());
                }
            }
            // 进度写入失败时，仍按实际提交结果结算。结束时再次写入完整记录。
            let _ = save(self.state, "job", &self.key, &entry);
        }
        Ok(())
    }
}
fn run(state: &Backend, i: &Value, events: Option<Channel<Value>>) -> Result<Value> {
    let key = required(i, "taskId")?.to_owned();
    let mode = required(i, "mode")?;
    let stop = Arc::new(AtomicBool::new(false));
    let entry = json!({"id":key,"title":i["title"],"mode":mode,"config":i["config"],"status":"running","started":chrono::Utc::now().timestamp_millis(),"logs":[]});
    {
        let mut active = lock(&state.transfers)?;
        ensure!(!active.contains_key(&key), "重复任务");
        save(state, "job", &key, &entry)?;
        active.insert(key.clone(), stop.clone());
        if mode == "transfer" {
            lock(&state.transfer_pauses)?.insert(key.clone(), Arc::new(AtomicBool::new(false)));
        }
    }
    let job = Job {
        state,
        key: key.clone(),
        events,
        stop,
        entry: Mutex::new(entry),
        started: std::time::Instant::now(),
        timeout: i["timeout"].as_u64().unwrap_or(0),
    };
    let result = (|| -> Result<Value> {
        match mode {
            "data" => data::compare(&job, i),
            "dataSync" => data::apply(&job, i),
            "schema" | "er" | "dictionary" => structure::snapshot(&job, i),
            "schemaSync" => structure::apply(&job, i),
            "transfer" => migrate::run(&job, i),
            "backup" | "restore" | "import" | "export" | "script" => {
                if matches!(mode, "restore" | "import" | "script") {
                    ensure!(i["acknowledged"] == true, "请先核对文件预览和写入目标");
                }
                let source = &i["request"];
                let cmd = match mode {
                    "backup" => "databases_export_sql",
                    "restore" | "script" => "connections_execute_sql_file",
                    "import" => "transfer_execute_import",
                    _ => "transfer_export_custom_data",
                };
                job.check()?;
                let handle = client(state, source)?;
                let mut db = lock(&handle)?;
                let _watch = job.watch(source, &db)?;
                let message = match mode {
                    "import" => "正在导入记录",
                    "script" | "restore" => "正在执行语句",
                    "backup" => "正在备份",
                    _ => "正在导出记录",
                };
                job.progress(message, 0, 0, true)?;
                transfer::with_progress(
                    state,
                    &mut db,
                    cmd,
                    source,
                    job.events.clone(),
                    &|n, total| {
                        job.check()?;
                        let interval = if total == 0 {
                            500
                        } else {
                            (total / 100).clamp(1, 500)
                        };
                        if n == total || n % interval == 0 {
                            let unit = match mode {
                                "script" | "restore" => "statements",
                                "backup" => "",
                                _ => "rows",
                            };
                            job.progress_in(message, n, total, false, unit)?;
                        }
                        Ok(())
                    },
                )
            }
            _ => bail!("无法识别的任务类型"),
        }
    })();
    lock(&state.transfers)?.remove(&key);
    lock(&state.transfer_pauses)?.remove(&key);
    let mut entry = lock(&job.entry)?;
    let mut res = match result {
        Ok(data) => data,
        Err(e) => {
            json!({"success":false,"canceled":job.stop.load(Ordering::Acquire),"message":format!("{e:#}")})
        }
    };
    let status = if res["canceled"] == true {
        "cancelled"
    } else if res["partial"] == true {
        "partial"
    } else if res["success"] == true {
        "success"
    } else {
        "failed"
    };
    if mode == "transfer" && res["committed"].is_array() {
        entry["committed"] = res["committed"].clone();
        entry["skipped"] = res["skipped"].clone();
        entry["remaining"] = res["remaining"].clone();
        entry["uncertain"] = res["uncertain"].clone();
        entry["createdOnly"] = res["createdOnly"].clone();
        entry["rows"] = res["rows"].clone();
    }
    entry["status"] = json!(status);
    entry["elapsed"] = json!(job.started.elapsed().as_millis());
    entry["message"] = res["message"].clone();
    res["status"] = json!(status);
    if mode == "transfer" {
        res["resumeId"] = json!(key);
        for field in ["missingOnly", "checkpoint", "logWarning"] {
            res[field] = entry[field].clone();
        }
    }
    if let Err(e) = save(state, "job", &key, &entry) {
        res["historyWarning"] = json!(e.to_string());
    }
    Ok(res)
}

// 预览只读取元数据，不写任务历史。与正式任务共用取消入口，但使用独立的任务 ID。
fn with_preview(
    state: &Backend,
    input: &Value,
    run: impl FnOnce(&AtomicBool) -> Result<Value>,
) -> Result<Value> {
    let stop = Arc::new(AtomicBool::new(false));
    let Some(id) = input.get("taskId").and_then(Value::as_str) else {
        return run(&stop);
    };
    {
        let mut active = lock(&state.transfers)?;
        ensure!(
            !id.is_empty() && !active.contains_key(id),
            "预览任务编号无效或重复"
        );
        active.insert(id.to_owned(), stop.clone());
    }
    let result = run(&stop);
    lock(&state.transfers)?.remove(id);
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"success":false,"canceled":true,"message":"已取消预览"}));
    }
    result
}

pub fn dispatch(
    state: &Backend,
    cmd: &str,
    i: &Value,
    events: Option<Channel<Value>>,
) -> Result<Value> {
    match cmd {
        "tools_job" => run(state, i, events),
        "tools_store" => records(state, i),
        "tools_results" | "tools_transfer_plan" => with_preview(state, i, |stop| {
            let report = |message: &str, current: usize, total: usize| {
                ensure!(!stop.load(Ordering::Acquire), "已取消预览");
                if let Some(channel) = &events {
                    let _ =
                        channel.send(json!({"message":message,"current":current,"total":total}));
                }
                Ok(())
            };
            if cmd == "tools_results" {
                data::results(state, i, report)
            } else if i["mode"] == "schema" {
                structure::preview(state, i, report)
            } else {
                migrate::plan(state, i, report)
            }
        }),
        "tools_routine" => structure::routine(state, i),
        "tools_save_image" => {
            use base64::Engine;
            let name = required(i, "name")?;
            ensure!(
                name.ends_with(".png") || name.ends_with(".pdf") || name.ends_with(".svg"),
                "无效图像格式"
            );
            let bytes =
                base64::engine::general_purpose::STANDARD.decode(required(i, "content")?)?;
            files::save(state, name, &bytes, None)
        }
        _ => bail!("未知工具命令"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    mod migration_cases {
        include!("transfer_tests.rs");
    }
    fn setup() -> Result<(Backend, Value, Value, tempfile::TempDir)> {
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let open = |name: &str| -> Result<Value> {
            let file = dir.path().join(format!("{name}.db"));
            drop(Connection::open(&file)?);
            let res = state.dispatch(
                "connections_create",
                &json!({"engine":"SQLite","name":name,"host":file,"savePassword":false}),
                None,
            )?;
            let loc =
                json!({"connectionId":res["connectionId"],"databaseName":"main","tableName":"t"});
            state.dispatch("connections_open", &loc, None)?;
            Ok(loc)
        };
        let a = open("local-a")?;
        let b = open("local-b")?;
        Ok((state, a, b, dir))
    }
    fn run_test(state: &Backend, mut i: Value) -> Result<Value> {
        i["taskId"] = json!(uuid::Uuid::new_v4().to_string());
        let r = state.dispatch("tools_job", &i, None)?;
        ensure!(r["success"] == true, "{}", r["message"]);
        Ok(r)
    }
    #[test]
    #[ignore = "百万行对比使用独立临时库"]
    fn million_row_comparison() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        for loc in [&a, &b] {
            let handle = client(&s, loc)?;
            let mut db = lock(&handle)?;
            db.command("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)")?;
            db.command("WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id<1000000) INSERT INTO t SELECT id,'item-'||id FROM seq")?;
        }
        let handle = client(&s, &b)?;
        lock(&handle)?.command("UPDATE t SET name='changed' WHERE id=999999")?;
        let res = run_test(
            &s,
            json!({"mode":"data","source":a,"target":b,"mapping":[{"source":"id","target":"id","key":true},{"source":"name","target":"name"}]}),
        )?;
        assert_eq!(
            res["counts"],
            json!({"same":999999,"changed":1,"source":0,"target":0})
        );
        let page = data::results(
            &s,
            &json!({"op":"page","status":"diff","token":res["token"]}),
            |_, _, _| Ok(()),
        )?;
        assert_eq!(page["total"], 1);
        assert_eq!(page["rows"][0]["target"][1], "changed");
        Ok(())
    }
    #[test]
    fn compare_composite_conflict_and_sync() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        for loc in [&a, &b] {
            let db = client(&s, loc)?;
            lock(&db)?
                .command("CREATE TABLE t(id INTEGER, sub INTEGER,name TEXT,PRIMARY KEY(id,sub))")?;
        }
        let src = client(&s, &a)?;
        let dst = client(&s, &b)?;
        lock(&src)?.command("INSERT INTO t VALUES (1,1,'张三'),(1,2,'O''Brien'),(2,1,NULL)")?;
        lock(&dst)?.command("INSERT INTO t VALUES (1,1,'旧'),(1,3,'多余'),(2,1,NULL)")?;
        let req = json!({"mode":"data","source":a,"target":b,"mapping":[{"source":"id","target":"id","key":true},{"source":"sub","target":"sub","key":true},{"source":"name","target":"name"}]});
        let compare = run_test(&s, req.clone())?;
        assert_eq!(
            compare["counts"],
            json!({"changed":1,"source":1,"target":1,"same":1})
        );
        let selection = || -> Result<Value> {
            let r = dispatch(
                &s,
                "tools_results",
                &json!({"token":compare["token"],"op":"page","status":"diff"}),
                None,
            )?;
            let keys = array(&r, "rows")
                .iter()
                .map(|v| &v["key"])
                .collect::<Vec<_>>();
            assert_eq!(keys.len(), 3);
            let plan = dispatch(
                &s,
                "tools_results",
                &json!({"token":compare["token"],"op":"plan","keys":keys}),
                None,
            )?;
            Ok(
                json!({"token":compare["token"],"mode":"dataSync","planId":plan["planId"],"acknowledged":true}),
            )
        };
        let plan = selection()?;
        lock(&dst)?.command("UPDATE t SET name='改动' WHERE sub=3")?;
        assert!(run_test(&s, plan).is_err());
        assert_eq!(
            lock(&dst)?
                .exec("SELECT count(*) FROM t WHERE name='旧'", 1)?
                .count()?,
            1
        );
        lock(&dst)?.command("UPDATE t SET name='多余' WHERE sub=3")?;
        run_test(&s, selection()?)?;
        assert_eq!(run_test(&s, req)?["counts"]["same"], 3);
        assert_eq!(
            dispatch(&s, "tools_store", &json!({"kind":"job","op":"list"}), None)?["items"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        Ok(())
    }
    #[test]
    fn tolerant_values_are_not_overwritten() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        let from = client(&s, &a)?;
        let to = client(&s, &b)?;
        for handle in [&from, &to] {
            lock(handle)?
                .command("CREATE TABLE t(id INTEGER PRIMARY KEY,tag TEXT,v REAL,label TEXT)")?;
        }
        lock(&from)?.command("INSERT INTO t VALUES(1,'abc',1.001,'new')")?;
        lock(&to)?.command("INSERT INTO t VALUES(1,'ABC',1.002,'old')")?;
        let mapping = ["id", "tag", "v", "label"]
            .map(|name| json!({"source":name,"target":name,"key":name=="id"}));
        let result = run_test(
            &s,
            json!({"mode":"data","source":a,"target":b,"tolerance":0.01,"ignoreCase":true,"mapping":mapping}),
        )?;
        let token = &result["token"];
        let page = data::results(
            &s,
            &json!({"op":"page","status":"changed","token":token}),
            |_, _, _| Ok(()),
        )?;
        let mut progress = vec![];
        let plan = data::results(
            &s,
            &json!({"op":"plan","token":token,"keys":[page["rows"][0]["key"]]}),
            |_, n, total| {
                progress.push((n, total));
                Ok(())
            },
        )?;
        assert_eq!(progress, vec![(0, 1), (1, 1)]);
        run_test(
            &s,
            json!({"mode":"dataSync","token":token,"planId":plan["planId"],"acknowledged":true}),
        )?;
        assert_eq!(
            lock(&to)?.exec("SELECT tag,v,label FROM t", 1)?.rows[0],
            json!(["ABC", 1.002, "new"])
        );
        Ok(())
    }
    #[test]
    fn preview_cancel_is_scoped_and_releases_id() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let input = json!({"taskId":"preview-a", "source":a, "target":b,
            "content":"structure","strategy":"append","pairs":[{"source":"t","target":"t"},{"source":"other","target":"other"}]});
        let from = client(&state, &a)?;
        lock(&from)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY)")?;
        let mut calls = 0;
        let result = with_preview(&state, &input, |stop| {
            assert!(with_preview(&state, &input, |_| Ok(ok())).is_err());
            assert_eq!(
                state.dispatch("transfer_cancel", &json!({"taskId":"other"}), None)?["accepted"],
                false
            );
            migrate::plan(&state, &input, |_, done, _| {
                ensure!(!stop.load(Ordering::Acquire), "取消");
                assert_eq!(done, 0);
                calls += 1;
                assert_eq!(
                    state.dispatch("transfer_cancel", &input, None)?["accepted"],
                    true
                );
                Ok(())
            })
        })?;
        assert_eq!(calls, 1);
        assert_eq!(result["canceled"], true);
        assert!(result.get("planId").is_none());
        assert_eq!(
            state.dispatch("transfer_cancel", &input, None)?["accepted"],
            false
        );
        assert!(with_preview(&state, &input, |_| bail!("预览失败")).is_err());
        assert!(with_preview(&state, &input, |_| Ok(ok())).is_ok());
        Ok(())
    }

    #[test]
    fn transfer_multi_table_preview() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        for loc in [&a, &b] {
            let handle = client(&state, loc)?;
            let mut db = lock(&handle)?;
            db.command("BEGIN")?;
            for n in 0..128 {
                let fk = if n == 0 {
                    String::new()
                } else {
                    format!(" REFERENCES t{}(id)", n - 1)
                };
                db.command(&format!(
                    "CREATE TABLE t{n}(id INTEGER PRIMARY KEY, parent INTEGER{fk}, note TEXT)"
                ))?;
            }
            db.command("COMMIT")?;
        }
        let pairs = (0..128)
            .rev()
            .map(|n| json!({"source":format!("t{n}"),"target":format!("t{n}")}))
            .collect::<Vec<_>>();
        let input = json!({"taskId":"batch-preview","source":a,"target":b,"content":"data","strategy":"upsert","pairs":pairs});
        let start = std::time::Instant::now();
        let plan = with_preview(&state, &input, |_| {
            migrate::plan(&state, &input, |_, _, _| Ok(()))
        })?;
        eprintln!("128 table preview: {:?}", start.elapsed());
        let steps = array(&plan, "steps");
        assert_eq!(steps.len(), 128);
        for (n, step) in steps.iter().enumerate() {
            assert_eq!(step["target"]["tableName"], format!("t{n}"));
            assert_eq!(step["keys"], json!(["id"]));
            assert_eq!(array(step, "mapping").len(), 3);
        }
        Ok(())
    }
    #[test]
    fn transfer_overlap_across_pairs_is_rejected() -> Result<()> {
        let (s, a, _, _dir) = setup()?;
        let handle = client(&s, &a)?;
        for name in ["t", "t2", "t3"] {
            lock(&handle)?.command(&format!("CREATE TABLE {name}(id INTEGER PRIMARY KEY)"))?;
        }
        let input = json!({"mode":"transfer","source":a,"target":a,"pairs":[{"source":"t","target":"t2"},{"source":"t2","target":"t3"}],"content":"data","strategy":"replace"});
        let err = migrate::plan(&s, &input, |_, _, _| Ok(())).unwrap_err();
        assert!(format!("{err:#}").contains("另一项的源表"));
        Ok(())
    }
    #[test]
    fn transfer_reuses_preview_and_reads_latest_rows() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        for db in [&src, &dst] {
            lock(db)?
                .command("CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT)")?;
        }
        let input = json!({"source":a,"target":b,"pairs":[{"source":"t","target":"t"}],"content":"data","strategy":"append"});
        let plan = migrate::plan(&state, &input, |_, _, _| Ok(()))?;
        lock(&src)?.command("INSERT INTO t(title) VALUES('新增')")?;
        lock(&dst)?.command("INSERT INTO t VALUES(5,'已有')")?;
        let request = json!({"mode":"transfer","planId":plan["planId"],"acknowledged":true});
        assert_eq!(run_test(&state, request)?["rows"], 1);
        assert_eq!(
            lock(&dst)?.exec("SELECT title FROM t ORDER BY id", 5)?.rows,
            vec![json!(["新增"]), json!(["已有"])]
        );
        Ok(())
    }
    #[test]
    fn transfer_stream_merge_and_empty_replace() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        for db in [&src, &dst] {
            lock(db)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY, title TEXT)")?;
        }
        lock(&src)?.command("INSERT INTO t VALUES(1,'新'),(2,'新增')")?;
        lock(&dst)?.command("INSERT INTO t VALUES(1,'旧'),(3,'保留')")?;
        let mut cfg = json!({"mode":"transfer","source":a,"target":b,"pairs":[{"source":"t","target":"t"}],"content":"data","strategy":"update","batchSize":1,"acknowledged":true});
        for (strategy, count) in [("update", 1), ("upsert", 2)] {
            cfg["strategy"] = json!(strategy);
            cfg["planId"] = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?["planId"].clone();
            assert_eq!(run_test(&state, cfg.clone())?["rows"], count);
        }
        let expected = json!([["新"], ["新增"], ["保留"]]);
        lock(&src)?.command("DELETE FROM t")?;
        cfg["strategy"] = json!("replace");
        cfg["planId"] = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?["planId"].clone();
        assert_eq!(run_test(&state, cfg)?["skipped"], json!(["t"]));
        assert_eq!(
            json!(lock(&dst)?.exec("SELECT title FROM t ORDER BY id", 5)?.rows),
            expected
        );
        Ok(())
    }
    #[test]
    fn transfer_parent_before_child_with_rename() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        for sql in [
            "CREATE TABLE parent(x INT, y INT, PRIMARY KEY(y,x))",
            "CREATE TABLE child(id INT PRIMARY KEY, a INT,b INT, FOREIGN KEY(a,b) REFERENCES parent(y,x))",
            "INSERT INTO parent VALUES(5,7)",
            "INSERT INTO child VALUES(1,7,5)",
        ] {
            lock(&src)?.command(sql)?;
        }
        let mut cfg = json!({"mode":"transfer","source":a,"target":b,"pairs":[{"source":"child","target":"c2"},{"source":"parent","target":"p2"}],"foreignKeys":true,"content":"both","strategy":"append","acknowledged":true});
        let plan = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?;
        assert_eq!(plan["steps"][0]["target"]["tableName"], "p2");
        cfg["planId"] = plan["planId"].clone();
        run_test(&state, cfg)?;
        assert_eq!(
            lock(&dst)?.exec("PRAGMA foreign_key_list(c2)", 2)?.rows[0][2],
            "p2"
        );
        assert_eq!(
            lock(&dst)?
                .exec("SELECT pk FROM pragma_table_info('p2') WHERE name='y'", 1)?
                .rows[0][0],
            1
        );
        Ok(())
    }
    #[test]
    fn transfer_generated_columns() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        lock(&src)?.command("CREATE TABLE acc_visitor_flow_config (id INTEGER PRIMARY KEY, amount INTEGER, total INTEGER GENERATED ALWAYS AS (coalesce(amount,0)*2) STORED, label TEXT AS ('a,)' || total) VIRTUAL)")?;
        lock(&src)?.command("INSERT INTO acc_visitor_flow_config(id,amount) VALUES (1,4)")?;
        let mut cfg = json!({"mode":"transfer","source":a,"target":b,"pairs":[{"source":"acc_visitor_flow_config","target":"flow_copy"}],"content":"both","strategy":"append","acknowledged":true});
        let plan = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?;
        let step = &plan["steps"][0];
        assert_eq!(step["generatedColumns"], json!(["total", "label"]));
        assert_eq!(array(step, "mapping").len(), 2);
        assert!(
            lock(&dst)?
                .exec("SELECT name FROM sqlite_schema WHERE name='flow_copy'", 1)?
                .rows
                .is_empty()
        );
        cfg["planId"] = plan["planId"].clone();
        run_test(&state, cfg)?;
        let mut db = lock(&dst)?;
        assert_eq!(
            db.exec("SELECT total,label FROM flow_copy", 1)?.rows[0],
            json!([8, "a,)8"])
        );
        db.command("UPDATE flow_copy SET amount=5")?;
        assert_eq!(
            db.exec("SELECT total,label FROM flow_copy", 1)?.rows[0],
            json!([10, "a,)10"])
        );
        Ok(())
    }
    #[test]
    fn transfer_preserves_column_defaults() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        lock(&src)?.command("CREATE TABLE ACT_EVT_LOG (TIME_STAMP_ TIMESTAMP DEFAULT CURRENT_TIMESTAMP, flag INT DEFAULT 0, note TEXT DEFAULT 'it''s ok')")?;
        let mut cfg = json!({"mode":"transfer","source":a,"target":b,"pairs":[{"source":"ACT_EVT_LOG","target":"ACT_EVT_LOG"}],"content":"structure","strategy":"append","acknowledged":true});
        let mut events = Vec::new();
        cfg["planId"] = migrate::plan(&state, &cfg, |message, done, total| {
            events.push((message.to_string(), done, total));
            Ok(())
        })?["planId"]
            .clone();
        assert!(events[0].0.contains("ACT_EVT_LOG"));
        assert_eq!((events[0].1, events[0].2), (0, 1));
        assert_eq!(events.last().unwrap().1, 1);
        run_test(&state, cfg)?;
        lock(&dst)?.command("INSERT INTO ACT_EVT_LOG DEFAULT VALUES")?;
        let rows = lock(&dst)?
            .exec("SELECT TIME_STAMP_,flag,note FROM ACT_EVT_LOG", 1)?
            .rows;
        assert!(!rows[0][0].is_null());
        assert_eq!(rows[0][1], 0);
        assert_eq!(rows[0][2], "it's ok");
        Ok(())
    }
    #[test]
    fn transfer_mapping_preflight_rollback() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        let src = client(&s, &a)?;
        let dst = client(&s, &b)?;
        lock(&src)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)")?;
        lock(&src)?.command("INSERT INTO t VALUES(1,' a '),(2,'b')")?;
        lock(&dst)?
            .command("CREATE TABLE t(id INTEGER PRIMARY KEY, title TEXT CHECK(title!='b'))")?;
        lock(&dst)?.command("INSERT INTO t VALUES(1,'old')")?;
        let mut cfg = json!({"mode":"transfer","source":a,"target":b,"pairs":[{"source":"t","target":"t","mapping":[{"source":"id","target":"id"},{"source":"name","target":"title","convert":"trim"}]}],"content":"data","strategy":"replace","batchSize":1,"acknowledged":true});
        let plan = migrate::plan(&s, &cfg, |_, _, _| Ok(()))?;
        cfg["planId"] = plan["planId"].clone();
        assert!(run_test(&s, cfg.clone()).is_err());
        assert_eq!(
            lock(&dst)?.exec("SELECT title FROM t", 1)?.rows[0][0],
            "old"
        );
        lock(&src)?.command("UPDATE t SET name='two' WHERE id=2")?;
        run_test(&s, cfg.clone())?;
        assert_eq!(
            lock(&dst)?.exec("SELECT title FROM t ORDER BY id", 2)?.rows,
            json!([["a"], ["two"]]).as_array().unwrap().clone()
        );
        lock(&dst)?.command("ALTER TABLE t ADD COLUMN further INTEGER")?;
        assert!(run_test(&s, cfg.clone()).is_err());
        cfg["target"] = a;
        assert!(migrate::plan(&s, &cfg, |_, _, _| Ok(())).is_err());
        Ok(())
    }
    #[test]
    fn transfer_reconfigure_after_create_conflict() -> Result<()> {
        let (state, a, b, _dir) = setup()?;
        let state = Arc::new(state);
        let src = client(&state, &a)?;
        let dst = client(&state, &b)?;
        for name in ["a", "b", "c"] {
            lock(&src)?.command(&format!("CREATE TABLE {name}(id INTEGER PRIMARY KEY)"))?;
            lock(&src)?.command(&format!("INSERT INTO {name} VALUES(1)"))?;
        }
        let mut cfg = json!({"taskId":"conflict","mode":"transfer","source":a,"target":b,
            "content":"both","strategy":"append","acknowledged":true,"onError":"pause","timeout":10,
            "pairs":[{"source":"a","target":"a"},{"source":"b","target":"b"},{"source":"c","target":"c"}]});
        cfg["planId"] = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?["planId"].clone();
        lock(&dst)?.command("CREATE TABLE b(id INTEGER PRIMARY KEY)")?;
        let listener = state.clone();
        let events = Channel::new(move |_| {
            if listener.decisions.lock().unwrap().contains_key("conflict") {
                listener
                    .dispatch(
                        "transfer_cancel",
                        &json!({"taskId":"conflict","decision":"reconfigure"}),
                        None,
                    )
                    .unwrap();
            }
            Ok(())
        });
        let res = run(&state, &cfg, Some(events))?;
        assert_eq!(res["reconfigure"], true);
        assert_eq!(res["committed"], json!(["a"]));
        assert_eq!(res["remaining"], json!(["b", "c"]));
        assert_eq!(lock(&dst)?.exec("SELECT count(*) FROM b", 1)?.count()?, 0);
        cfg["taskId"] = json!("resume");
        cfg["pairs"] = json!([{"source":"b","target":"b"},{"source":"c","target":"c"}]);
        cfg["planId"] = migrate::plan(&state, &cfg, |_, _, _| Ok(()))?["planId"].clone();
        let resumed = run(&state, &cfg, None)?;
        assert_eq!(resumed["success"], true, "{resumed}");
        assert_eq!(resumed["rows"], 2);
        Ok(())
    }

    #[test]
    fn transfer_history_identifies_uncommitted_tables() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        let src = client(&s, &a)?;
        let dst = client(&s, &b)?;
        for name in ["t", "t2", "t3"] {
            for handle in [&src, &dst] {
                lock(handle)?.command(&format!("CREATE TABLE {name}(id INTEGER PRIMARY KEY)"))?;
            }
            lock(&src)?.command(&format!("INSERT INTO {name} VALUES(1)"))?;
        }
        lock(&dst)?.command("INSERT INTO t2 VALUES(1)")?;
        let mut cfg = json!({"taskId":"partial","mode":"transfer","source":a,"target":b,"content":"data","strategy":"append","acknowledged":true,
            "pairs":[{"source":"t","target":"t"},{"source":"t2","target":"t2"},{"source":"t3","target":"t3"}]});
        cfg["planId"] = migrate::plan(&s, &cfg, |_, _, _| Ok(()))?["planId"].clone();
        let res = run(&s, &cfg, None)?;
        assert_eq!(res["status"], "partial");
        let logs = records(&s, &json!({"kind":"job","op":"list"}))?;
        assert_eq!(logs["items"][0]["committed"], json!(["t"]));
        assert_eq!(logs["items"][0]["remaining"], json!(["t2", "t3"]));
        assert_eq!(lock(&dst)?.exec("SELECT count(*) FROM t", 1)?.count()?, 1);
        assert_eq!(lock(&dst)?.exec("SELECT count(*) FROM t3", 1)?.count()?, 0);
        Ok(())
    }

    #[test]
    fn structure_sync_and_templates() -> Result<()> {
        let (s, a, b, _dir) = setup()?;
        let src = client(&s, &a)?;
        let dst = client(&s, &b)?;
        lock(&src)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY,name TEXT)")?;
        lock(&src)?.command("CREATE INDEX ix ON t(name DESC,id)")?;
        lock(&dst)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY)")?;
        let res = run_test(&s, json!({"mode":"schema","source":a,"target":b}))?;
        let mut req = json!({"mode":"schema","source":a,"target":b,"tables":[{"name":"t","source":res["source"]["tables"][0]["stamp"],"target":res["target"]["tables"][0]["stamp"]}]});
        let mut progress = vec![];
        let plan = structure::preview(&s, &req, |_, n, total| {
            progress.push((n, total));
            Ok(())
        })?;
        assert_eq!(progress.first(), Some(&(0, 1)));
        assert_eq!(progress.last(), Some(&(1, 1)));
        assert!(text(&plan, "sql").contains("DESC"));
        req["mode"] = json!("schemaSync");
        req["planId"] = plan["planId"].clone();
        req["acknowledged"] = json!(true);
        run_test(&s, req.clone())?;
        assert!(run_test(&s, req).is_err());
        assert_eq!(
            designer::inspect(&mut *lock(&dst)?, &b)?["design"]["indexes"][0]["name"],
            "ix"
        );
        assert!(
            save(
                &s,
                "template",
                "k",
                &json!({"source":{"password":"excluded"}})
            )
            .is_err()
        );
        Ok(())
    }
}
