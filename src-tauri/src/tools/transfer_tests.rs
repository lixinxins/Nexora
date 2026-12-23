use super::*;

fn transfer_request(a: &Value, b: &Value, key: &str) -> Value {
    json!({"taskId":key,"mode":"transfer","source":a,"target":b,
        "config":{"source":a,"target":b,"scope":"single","content":"both","strategy":"append"},
        "content":"both","strategy":"append","pairs":[{"source":"t","target":"t"}],
        "acknowledged":true,"reviewed":true,"batchSize":2})
}
fn execute_transfer(s: &Backend, mut input: Value) -> Result<Value> {
    input["planId"] = migrate::plan(s, &input, |_, _, _| Ok(()))?["planId"].clone();
    run(s, &input, None)
}

#[test]
fn transfer_append_conflict_options_and_snapshot() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    for db in [&src, &dst] {
        lock(db)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)")?;
    }
    lock(&src)?.command("INSERT INTO t VALUES(1,'new'),(2,'inserted')")?;
    lock(&dst)?.command("INSERT INTO t VALUES(1,'old')")?;
    for (policy, n, expected) in [
        ("pause", 0, "old"),
        ("skip", 1, "old"),
        ("update", 2, "new"),
    ] {
        let mut req = transfer_request(&a, &b, policy);
        req["snapshot"] = json!(true);
        req["conflicts"] = json!(policy);
        let res = execute_transfer(&s, req)?;
        assert_eq!(res["success"], policy != "pause", "{res}");
        assert_eq!(res["rows"], n, "{res}");
        let rows = lock(&dst)?.exec("SELECT name FROM t ORDER BY id", 5)?.rows;
        assert_eq!(rows[0][0], expected);
        assert_eq!(rows.len(), if policy == "pause" { 1 } else { 2 });
    }
    Ok(())
}

#[test]
fn transfer_empty_cascade_then_nonempty_rejected() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    for db in [&src, &dst] {
        lock(db)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY)")?;
    }
    lock(&dst)?.command("CREATE TABLE c(id INTEGER REFERENCES t(id) ON DELETE CASCADE)")?;
    lock(&dst)?.command("INSERT INTO t VALUES(1)")?;
    lock(&dst)?.command("INSERT INTO c VALUES(1)")?;
    let mut req = transfer_request(&a, &b, "empty");
    req["strategy"] = json!("replace");
    let res = execute_transfer(&s, req.clone())?;
    assert_eq!(res["skipped"], json!(["t"]), "{res}");
    lock(&src)?.command("INSERT INTO t VALUES(2)")?;
    req["taskId"] = json!("nonempty");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["success"], false, "{res}");
    assert_eq!(lock(&dst)?.exec("SELECT id FROM c", 1)?.count()?, 1);
    assert_eq!(lock(&dst)?.exec("SELECT id FROM t", 1)?.count()?, 1);
    Ok(())
}

#[test]
fn transfer_resume_segment_once_after_failure() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    lock(&src)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY,name TEXT)")?;
    lock(&dst)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY,name TEXT CHECK(name!='bad'))")?;
    lock(&src)?.command("INSERT INTO t VALUES(-9,'a'),(0,'b'),(3,'bad'),(4,'d'),(5,'e')")?;
    let mut req = transfer_request(&a, &b, "original");
    req["segmented"] = json!(true);
    req["config"]["segmented"] = json!(true);
    let first = execute_transfer(&s, req.clone())?;
    assert_eq!(first["success"], false, "{first}");
    assert_eq!(first["checkpoint"]["rows"], 2, "{first}");
    assert_eq!(first["checkpoint"]["cursor"], "0");
    assert_eq!(lock(&dst)?.exec("SELECT COUNT(*) FROM t", 1)?.count()?, 2);
    lock(&src)?.command("UPDATE t SET name='c' WHERE id=3")?;
    req["resumeId"] = json!("original");
    req["taskId"] = json!("child");
    let second = migrate::plan(&s, &req, |_, _, _| Ok(()))?;
    let res = execute_transfer(&s, req.clone())?;
    assert_eq!(res["success"], true, "{res}");
    assert_eq!(res["rows"], 5);
    assert!(res["checkpoint"].is_null());
    req["taskId"] = json!("late");
    req["planId"] = second["planId"].clone();
    let late = run(&s, &req, None)?;
    assert_eq!(late["success"], false, "{late}");
    assert!(migrate::plan(&s, &req, |_, _, _| Ok(())).is_err());
    assert_eq!(lock(&dst)?.exec("SELECT COUNT(*) FROM t", 1)?.count()?, 5);
    Ok(())
}

#[test]
fn transfer_recovery_legacy_empty_and_prior_commits() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    for name in ["present", "missing", "pending"] {
        lock(&src)?.command(&format!("CREATE TABLE {name}(id INTEGER PRIMARY KEY)"))?;
    }
    lock(&src)?.command("INSERT INTO pending VALUES(1)")?;
    lock(&dst)?.command("CREATE TABLE present(id INTEGER PRIMARY KEY)")?;
    lock(&dst)?.command("INSERT INTO present VALUES(7)")?;
    let mut req = transfer_request(&a, &b, "child");
    req["config"]["scope"] = json!("multi");
    save(
        &s,
        "job",
        "old",
        &json!({"mode":"transfer","config":req["config"],"id":"old","status":"interrupted","started":1,"rows":12,"committed":["done"],"skipped":["present","missing"],"remaining":["pending"]}),
    )?;
    req["pairs"] = json!([{"source":"present","target":"present"},{"source":"missing","target":"missing"},{"source":"pending","target":"pending"}]);
    req["resumeId"] = json!("old");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["skipped"], json!(["present", "missing"]), "{res}");
    assert_eq!(res["committed"], json!(["done", "pending"]));
    assert_eq!(res["rows"], 13);
    assert_eq!(lock(&dst)?.exec("SELECT id FROM present", 1)?.count()?, 7);
    assert_eq!(
        lock(&dst)?
            .exec("SELECT COUNT(*) FROM missing", 1)?
            .count()?,
        0
    );
    Ok(())
}

#[test]
fn transfer_logs_keep_all_pages() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    lock(&src)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY)")?;
    lock(&src)?.command("WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM n WHERE id<205) INSERT INTO t SELECT id FROM n")?;
    let mut req = transfer_request(&a, &b, "history");
    req["batchSize"] = json!(1);
    req["segmented"] = json!(true);
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["rows"], 205, "{res}");
    let logs = records(&s, &json!({"op":"logs","kind":"job","key":"history"}))?;
    assert!(array(&logs, "items").len() >= 206);
    assert!(
        array(&logs, "items")[0]
            .as_str()
            .unwrap()
            .contains("累计 1 行")
    );
    Ok(())
}

#[test]
fn transfer_rebuild_replaces_different_schema_and_empty_target() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    lock(&src)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY, fresh TEXT DEFAULT 'source')")?;
    lock(&src)?.command("INSERT INTO t(id) VALUES(1),(2),(3)")?;
    lock(&dst)?.command("CREATE TABLE t(legacy TEXT NOT NULL)")?;
    lock(&dst)?.command("INSERT INTO t VALUES('old')")?;
    let mut req = transfer_request(&a, &b, "unconfirmed");
    req["strategy"] = json!("rebuild");
    let preview = migrate::plan(&s, &req, |_, _, _| Ok(()))?;
    assert_eq!(preview["steps"][0]["dropSql"], "DROP TABLE \"t\"");
    req["planId"] = preview["planId"].clone();
    let denied = run(&s, &req, None)?;
    assert_eq!(denied["success"], false);
    assert_eq!(
        lock(&dst)?.exec("SELECT legacy FROM t", 1)?.rows[0][0],
        "old"
    );
    req["rebuildConfirmed"] = json!(true);
    req["taskId"] = json!("replace");
    req["segmented"] = json!(true);
    let res = execute_transfer(&s, req.clone())?;
    assert_eq!(res["rows"], 3, "{res}");
    assert_eq!(
        lock(&dst)?
            .exec("SELECT COUNT(*) FROM t WHERE fresh='source'", 1)?
            .count()?,
        3
    );
    lock(&src)?.command("DELETE FROM t")?;
    req["taskId"] = json!("empty-rebuild");
    req["segmented"] = json!(false);
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["skipped"], json!(["t"]), "{res}");
    assert_eq!(
        lock(&dst)?.exec("SELECT COUNT(fresh) FROM t", 1)?.count()?,
        0
    );
    Ok(())
}

#[test]
fn transfer_rebuild_drift_and_dependencies_are_safe() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    lock(&src)?.command("CREATE TABLE t(fresh TEXT)")?;
    lock(&dst)?.command("CREATE TABLE t(id INTEGER PRIMARY KEY)")?;
    lock(&dst)?.command("INSERT INTO t VALUES(9)")?;
    let mut req = transfer_request(&a, &b, "drift");
    req["strategy"] = json!("rebuild");
    req["rebuildConfirmed"] = json!(true);
    req["planId"] = migrate::plan(&s, &req, |_, _, _| Ok(()))?["planId"].clone();
    lock(&dst)?.command("ALTER TABLE t ADD COLUMN other INT")?;
    assert_eq!(run(&s, &req, None)?["success"], false);
    lock(&dst)?.command("CREATE TABLE dependent(fk INTEGER REFERENCES t(id) ON DELETE CASCADE)")?;
    lock(&dst)?.command("INSERT INTO dependent VALUES(9)")?;
    req["taskId"] = json!("dependency");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["success"], false, "{res}");
    assert_eq!(lock(&dst)?.exec("SELECT fk FROM dependent", 1)?.count()?, 9);
    assert_eq!(lock(&dst)?.exec("SELECT id FROM t", 1)?.count()?, 9);
    Ok(())
}

#[test]
#[ignore = "requires a local mysqld executable, starts a private socket-only test instance"]
#[cfg(unix)]
fn transfer_mysql_isolated_rebuild() -> Result<()> {
    use std::{process::Command, time::Duration};
    let (s, mut a, mut b, _dir) = setup()?;
    let dir = tempfile::Builder::new()
        .prefix("nxmysql")
        .tempdir_in("/tmp")?;
    let socket = dir.path().join("db.sock");
    let server = std::env::var("MYSQLD").unwrap_or_else(|_| "mysqld".into());
    let mut command = Command::new(&server);
    command
        .arg("--no-defaults")
        .arg(format!("--datadir={}", dir.path().join("data").display()))
        .args([
            "--skip-networking",
            "--mysqlx=0",
            "--skip-log-bin",
            "--secure-file-priv=NULL",
        ])
        .arg(format!("--socket={}", socket.display()))
        .arg(format!("--pid-file={}", dir.path().join("pid").display()));
    let mut init = Command::new(&server);
    init.args(command.get_args()).arg("--initialize-insecure");
    ensure!(init.status()?.success(), "独立 MySQL 初始化失败");
    struct Server(std::process::Child);
    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let mut child = Server(command.spawn()?);
    for _ in 0..200 {
        ensure!(child.0.try_wait()?.is_none(), "独立 MySQL 提前退出");
        if socket.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    ensure!(socket.exists(), "缺少临时套接字");
    let connect = || {
        mysql::Conn::new(
            mysql::OptsBuilder::new()
                .socket(Some(socket.to_str().unwrap()))
                .user(Some("root")),
        )
    };
    for (loc, name) in [(&mut a, "nx_source"), (&mut b, "nx_target")] {
        let mut db = Db::My(connect()?);
        ensure!(
            db.exec("SELECT @@socket", 1)?.rows[0][0] == socket.to_str().unwrap(),
            "测试专用套接字不匹配"
        );
        db.command(&format!("CREATE DATABASE {name}"))?;
        db.command(&format!("USE {name}"))?;
        loc["databaseName"] = json!(name);
        lock(&s.local)?.insert(id(loc)?, pool::standalone(db));
    }
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    lock(&src)?.command(
        "CREATE TABLE t(id INT PRIMARY KEY,flag BIT(1), data BLOB, note TEXT) ENGINE=InnoDB",
    )?;
    lock(&src)?.command(
        "INSERT INTO t VALUES(1,b'0',X'0000FF',CONCAT('a',CHAR(0),'b')),(2,b'1',NULL,'b')",
    )?;
    lock(&dst)?.command("CREATE TABLE t(legacy INT)")?;
    lock(&dst)?.command("INSERT INTO t VALUES(999)")?;
    let mut req = transfer_request(&a, &b, "mysql-rebuild");
    req["strategy"] = json!("rebuild");
    req["snapshot"] = json!(true);
    req["rebuildConfirmed"] = json!(true);
    let res = execute_transfer(&s, req.clone())?;
    assert_eq!(res["rows"], 2, "{res}");
    assert_eq!(
        lock(&dst)?
            .exec(
                "SELECT HEX(data), HEX(note), CAST(flag AS UNSIGNED) FROM t WHERE id=1",
                1
            )?
            .rows[0],
        json!(["0000FF", "610062", "0"])
    );
    lock(&src)?.command("INSERT INTO t VALUES(3,b'1',NULL,NULL)")?;
    req["taskId"] = json!("mysql-skip");
    req["strategy"] = json!("append");
    req["conflicts"] = json!("skip");
    let res = execute_transfer(&s, req.clone())?;
    assert_eq!(res["rows"], 1, "{res}");
    lock(&src)?.command("DELETE FROM t")?;
    req["taskId"] = json!("mysql-empty");
    req["strategy"] = json!("rebuild");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["skipped"], json!(["t"]), "{res}");
    assert_eq!(lock(&dst)?.exec("SELECT COUNT(*) FROM t", 1)?.count()?, 0);
    Ok(())
}

#[test]
fn transfer_rebuild_children_before_referenced_parents() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    lock(&dst)?.command("CREATE TABLE parent(id INTEGER PRIMARY KEY)")?;
    lock(&dst)?.command("CREATE TABLE child(id INTEGER PRIMARY KEY REFERENCES parent(id))")?;
    for name in ["parent", "child"] {
        lock(&src)?.command(&format!("CREATE TABLE {name}(id INTEGER PRIMARY KEY)"))?;
        lock(&src)?.command(&format!("INSERT INTO {name} VALUES(7)"))?;
        lock(&dst)?.command(&format!("INSERT INTO {name} VALUES(2)"))?;
    }
    let mut req = transfer_request(&a, &b, "children");
    req["strategy"] = json!("rebuild");
    req["pairs"] =
        json!([{"source":"parent","target":"parent"},{"source":"child","target":"child"}]);
    req["rebuildConfirmed"] = json!(true);
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["committed"], json!(["child", "parent"]), "{res}");
    for name in ["parent", "child"] {
        assert_eq!(
            lock(&dst)?
                .exec(&format!("SELECT id FROM {name}"), 1)?
                .count()?,
            7
        );
    }
    Ok(())
}

#[test]
fn transfer_correct_value_and_pause_between_tables() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let s = Arc::new(s);
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    for name in ["t", "t2"] {
        lock(&src)?.command(&format!(
            "CREATE TABLE {name}(id INTEGER PRIMARY KEY, note TEXT)"
        ))?;
        lock(&dst)?.command(&format!(
            "CREATE TABLE {name}(id INTEGER PRIMARY KEY, note TEXT NOT NULL)"
        ))?;
    }
    lock(&src)?.command("INSERT INTO t VALUES(1,NULL)")?;
    lock(&src)?.command("INSERT INTO t2 VALUES(2,'original')")?;
    let mut req = transfer_request(&a, &b, "fix");
    req["onError"] = json!("pause");
    req["timeout"] = json!(10);
    req["pairs"] = json!([{"source":"t","target":"t"},{"source":"t2","target":"t2"}]);
    req["planId"] = migrate::plan(&s, &req, |_, _, _| Ok(()))?["planId"].clone();
    let listener = s.clone();
    let events = Channel::new(move |_| {
        let phase = listener
            .decisions
            .lock()
            .unwrap()
            .get("fix")
            .map(|d| d.phase);
        if let Some(phase) = phase {
            let choice = match phase {
                "value" => {
                    decide(&listener, &json!({"taskId":"fix","decision":"pause"})).unwrap();
                    json!({"taskId":"fix","decision":"correct","value":"\"corrected\""})
                }
                "paused" => json!({"taskId":"fix","decision":"resume"}),
                other => panic!("Unexpected {other}"),
            };
            decide(&listener, &choice).unwrap();
        }
        Ok(())
    });
    let result = run(&s, &req, Some(events))?;
    assert_eq!(result["success"], true, "{result}");
    assert_eq!(
        lock(&dst)?.exec("SELECT note FROM t", 1)?.rows[0][0],
        "corrected"
    );
    assert!(lock(&src)?.exec("SELECT note FROM t", 1)?.rows[0][0].is_null());
    let logs = records(&s, &json!({"op":"logs","kind":"job","key":"fix"}))?;
    assert!(logs.to_string().contains("已在提交边界暂停"));
    assert!(!logs.to_string().contains("corrected"));
    Ok(())
}

#[test]
fn transfer_verify_direct_row_count_before_commit() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    let dst = client(&s, &b)?;
    for db in [&src, &dst] {
        lock(db)?.command("CREATE TABLE t(n INTEGER)")?;
    }
    lock(&src)?.command("INSERT INTO t VALUES(1),(2)")?;
    lock(&dst)?.command("INSERT INTO t VALUES(3)")?;
    lock(&dst)?.command(
        "CREATE TRIGGER duplicate AFTER INSERT ON t BEGIN INSERT INTO t VALUES(99); END",
    )?;
    let req = transfer_request(&a, &b, "count");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["success"], false, "{res}");
    assert!(text(&res, "message").contains("行数校验失败"));
    assert_eq!(
        lock(&dst)?.exec("SELECT n FROM t", 10)?.rows,
        vec![json!([3])]
    );
    Ok(())
}

#[test]
fn transfer_legacy_route_rejects_later_commit_and_preserves_other_pending() -> Result<()> {
    let (s, a, b, _dir) = setup()?;
    let src = client(&s, &a)?;
    lock(&src)?.command("CREATE TABLE t(n INTEGER)")?;
    lock(&src)?.command("INSERT INTO t VALUES(1)")?;
    let mut req = transfer_request(&a, &b, "child");
    req["config"]["scope"] = json!("multi");
    req["strategy"] = json!("rebuild");
    for (i, key) in ["old", "new"].iter().enumerate() {
        let item = json!({"mode":"transfer","config":req["config"],"id":key,"started":i+1,"status":"interrupted","rows":0,
            "committed":if i==0{json!([])}else{json!(["a"])},"remaining":if i==0{json!(["a","t","b"])}else{json!(["t","b"])}});
        save(&s, "job", key, &item)?;
    }
    req["resumeId"] = json!("old");
    assert!(migrate::plan(&s, &req, |_, _, _| Ok(())).is_err());
    req["resumeId"] = json!("new");
    let res = execute_transfer(&s, req)?;
    assert_eq!(res["remaining"], json!(["b"]), "{res}");
    assert_eq!(res["committed"], json!(["a", "t"]));
    Ok(())
}
