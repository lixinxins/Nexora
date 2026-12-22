use crate::*;
use rusqlite::{Connection, OptionalExtension, params};
use std::{fs, path::Path, time::Duration};

pub fn open(dir: &Path) -> Result<Connection> {
    fs::create_dir_all(dir)?;
    let target = dir.join("nexora.sqlite");
    let mut db = Connection::open(&target)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600))?;
    }
    db.busy_timeout(Duration::from_secs(8))?;
    db.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA trusted_schema=OFF;",
    )?;
    let tx = db.transaction()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        let v: i64 = tx.query_row("SELECT version FROM schema_version WHERE id=1", [], |r| {
            r.get(0)
        })?;
        ensure!(
            (9..=12).contains(&v),
            "当前 Nexora 不支持本地配置库版本 {v}"
        );
    }
    tx.execute_batch(include_str!("schema.sql"))?;
    tx.commit()?;
    Ok(db)
}

pub fn rows(db: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<Vec<Value>> {
    let mut st = db.prepare(sql)?;
    let values = st.query_map(args, |r| r.get::<_, String>(0))?;
    values.map(|s| Ok(serde_json::from_str(&s?)?)).collect()
}

fn saved(db: &Connection) -> Result<Vec<Value>> {
    let mut entries = rows(db,"SELECT json_object('id',CAST(q.id AS TEXT),'scope',json_array(c.engine,c.id,q.database_name),
      'name',q.name,'sql',q.sql_text) FROM saved_queries q JOIN saved_connections c ON c.id=q.connection_id
      ORDER BY q.updated_at DESC,q.id DESC",[])?;
    // 与前端 queryScope() 的 JSON.stringify 结果保持一致。
    for item in &mut entries {
        item["scope"] = Value::String(item["scope"].to_string());
    }
    Ok(entries)
}

pub fn purge_history(db: &Connection, days: i64) -> Result<()> {
    if days > 0 {
        db.execute(
            "DELETE FROM workspace_query_runs WHERE executed_at < datetime('now','-'||?1||' days')",
            [days],
        )?;
    }
    Ok(())
}

pub fn queries(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    let mut db = lock(&state.db)?;
    if cmd == "saved_queries_list" {
        return Ok(Value::Array(saved(&db)?));
    }
    if cmd == "queries_clear_history" {
        db.execute("DELETE FROM workspace_query_runs", [])?;
        return Ok(ok());
    }
    if cmd == "queries_history" {
        let id = id(i)?;
        let opts = &i["options"];
        let size = opts["pageSize"].as_i64().unwrap_or(10).clamp(1, 100);
        let offset = (opts["page"].as_i64().unwrap_or(1).clamp(1, 100000000) - 1) * size;
        let term = text(opts, "keyword").trim();
        let high: i64 = db.query_row(
            "SELECT COALESCE(max(id),0) FROM workspace_query_runs WHERE connection_id=?",
            [id],
            |r| r.get(0),
        )?;
        let upper = opts["beforeId"].as_i64().unwrap_or(high).min(high);
        let days = i["historyDays"].as_i64().unwrap_or(30).max(0);
        if days == 0 {
            return Ok(json!({"items":[],"beforeId":upper,"total":0}));
        }
        purge_history(&db, days)?;
        let filter = " FROM workspace_query_runs WHERE connection_id=?1 AND id<=?2
          AND (?3=0 OR executed_at>=datetime('now','-'||?3||' days'))
          AND (?4='' OR instr(lower(sql_text),lower(?4)) OR instr(lower(database_name),lower(?4)))";
        let total: i64 = db.query_row(
            &format!("SELECT count(*) {filter}"),
            params![id, upper, days, term],
            |r| r.get(0),
        )?;
        let sql=format!("SELECT json_object('id',id,'connectionId',connection_id,'databaseName',database_name,
          'sql',sql_text,'createdAt',unixepoch(executed_at)*1000,'success',success,'durationMs',duration_ms)
          {filter} ORDER BY id DESC LIMIT ?5 OFFSET ?6");
        let items = rows(&db, &sql, params![id, upper, days, term, size, offset])?;
        return Ok(json!({"items":items,"total":total,"beforeId":upper}));
    }
    let (engine, conn, name): (String, i64, String) = serde_json::from_str(text(i, "scope"))?;
    let tx = db.transaction()?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM saved_connections WHERE id=? AND engine=?)",
        params![conn, engine],
        |r| r.get(0),
    )?;
    ensure!(exists, "关联连接不存在");
    let key = i["id"].as_str().map(str::parse::<i64>).transpose()?;
    if cmd == "saved_queries_remove" {
        ensure!(
            tx.execute(
                "DELETE FROM saved_queries WHERE id=? AND connection_id=? AND database_name=?",
                params![key, conn, name]
            )? == 1,
            "原查询已不可用"
        );
        let items = saved(&tx)?;
        tx.commit()?;
        return Ok(Value::Array(items));
    }
    let title = required(i, "name")?.trim();
    let sql = i["sql"].as_str();
    ensure!(
        title.chars().count() <= 128 && sql.is_none_or(|s| !s.trim().is_empty()),
        "查询名称过长或 SQL 为空"
    );
    let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM saved_queries WHERE connection_id=? AND database_name=? AND name=? COLLATE NOCASE AND id<>?)",params![conn,name,title,key.unwrap_or(-1)],|r|r.get(0))?;
    ensure!(!duplicate, "此数据库已有同名查询");
    let key = if let Some(key) = key {
        ensure!(tx.execute("UPDATE saved_queries SET name=?,sql_text=coalesce(?,sql_text),updated_at=CURRENT_TIMESTAMP WHERE id=? AND connection_id=? AND database_name=?",params![title,sql,key,conn,name])?==1,"原查询已不可用");
        key
    } else {
        tx.execute(
            "INSERT INTO saved_queries(connection_id,database_name,name,sql_text) VALUES(?,?,?,?)",
            params![conn, name, title, sql.context("请输入 SQL 语句")?],
        )?;
        tx.last_insert_rowid()
    };
    let items = saved(&tx)?;
    let item = items
        .iter()
        .find(|r| r["id"] == key.to_string())
        .context("查询不存在")?;
    let response = json!({"items":items,"saved":item});
    tx.commit()?;
    Ok(response)
}

pub fn record(state: &Backend, conn: i64, database: &str, sql: &str, result: &Value) -> Result<()> {
    let db = lock(&state.db)?;
    db.execute("INSERT INTO workspace_query_runs(connection_id,connection_name,engine,database_name,sql_text,success,query_count,duration_ms,error_message)
       SELECT id,name,engine,?,?,?,?,?,? FROM saved_connections WHERE id=?",
       params![database,sql,result["success"].as_bool().unwrap_or(false),result["queryCount"].as_i64().unwrap_or(1),
       result["durationMs"].as_i64(), if result["success"]==true {""} else {text(result,"message")},conn])?;
    Ok(())
}

pub fn check_group(db: &Connection, key: Option<i64>, engine: &str) -> Result<()> {
    if let Some(key) = key {
        let kind = if matches!(engine, "SSH" | "RDP") {
            "ssh"
        } else {
            "database"
        };
        ensure!(
            db.query_row(
                "SELECT category FROM connection_groups WHERE id=?",
                [key],
                |r| r.get::<_, String>(0)
            )
            .optional()?
            .as_deref()
                == Some(kind),
            "分组不存在或类型不匹配"
        );
    }
    Ok(())
}
pub fn groups(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    let mut db = lock(&state.db)?;
    if cmd == "connections_list_groups" {
        return Ok(Value::Array(rows(&db,"SELECT json_object('id',g.id,'name',g.name,'category',g.category,'connectionCount',count(c.id))
        FROM connection_groups g LEFT JOIN saved_connections c ON c.group_id=g.id GROUP BY g.id ORDER BY g.name",[])?));
    }
    let tx = db.transaction()?;
    let group = i["groupId"].as_i64();
    let mut out = ok();
    let affected = match cmd {
        "connections_create_group" | "connections_rename_group" => {
            let name = required(i, "name")?.trim();
            ensure!(name.chars().count() <= 30, "分组名称不能超过 30 个字符");
            if cmd == "connections_create_group" {
                let category = required(i, "category")?;
                ensure!(matches!(category, "database" | "ssh"), "分组类型错误");
                tx.execute(
                    "INSERT INTO connection_groups(name,category) VALUES(?,?)",
                    params![name, category],
                )?;
                out["groupId"] = json!(tx.last_insert_rowid());
                1
            } else {
                tx.execute(
                    "UPDATE connection_groups SET name=? WHERE id=?",
                    params![name, group],
                )?
            }
        }
        "connections_delete_group" => {
            tx.execute("DELETE FROM connection_groups WHERE id=?", [group])?
        }
        "connections_update_group_members" | "connections_set_group" => {
            let ids = if cmd == "connections_set_group" {
                vec![json!(id(i)?)]
            } else {
                let key = group.context("缺少分组")?;
                tx.query_row("SELECT id FROM connection_groups WHERE id=?", [key], |_| {
                    Ok(())
                })?;
                for old in array(i, "removed") {
                    tx.execute(
                        "UPDATE saved_connections SET group_id=NULL WHERE id=? AND group_id=?",
                        params![old.as_i64(), key],
                    )?;
                }
                array(i, "added").to_vec()
            };
            for member in ids {
                let id = member.as_i64().context("无效连接")?;
                let engine: String = tx.query_row(
                    "SELECT engine FROM saved_connections WHERE id=?",
                    [id],
                    |r| r.get(0),
                )?;
                check_group(&tx, group, &engine)?;
                tx.execute(
                    "UPDATE saved_connections SET group_id=? WHERE id=?",
                    params![group, id],
                )?;
            }
            1
        }
        "connections_update_sort_orders" => {
            for order in array(i, "orders") {
                tx.execute(
                    "UPDATE saved_connections SET sort_order=? WHERE id=?",
                    params![order["sortOrder"].as_i64(), order["id"].as_i64()],
                )?;
            }
            1
        }
        "connections_update_color" => tx.execute(
            "UPDATE saved_connections SET color=? WHERE id=?",
            params![text(i, "color"), id(i)?],
        )?,
        "connections_update_environment" => tx.execute(
            "UPDATE saved_connections SET environment=? WHERE id=?",
            params![text(i, "environment"), id(i)?],
        )?,
        _ => bail!("未知分组操作"),
    };
    ensure!(affected != 0, "分组或连接不存在");
    tx.commit()?;
    Ok(out)
}
pub fn record_metadata(state: &Backend, key: i64, detail: &Value) -> Result<()> {
    let count = |field: &str| -> usize {
        array(detail, field).len()
            + array(detail, "schemas")
                .iter()
                .map(|schema| array(schema, field).len())
                .sum::<usize>()
    };
    let tables = count("tables");
    let views = count("views") + count("materializedViews");
    let functions = count("functions");
    let procedures = count("procedures");
    let objects = tables
        + views
        + functions
        + procedures
        + count("triggers")
        + array(detail, "indexes").len();
    let db = lock(&state.db)?;
    db.execute(
        "INSERT INTO workspace_database_stats
         (connection_id,database_name,engine,table_count,view_count,function_count,procedure_count,object_count)
         SELECT id,?,engine,?,?,?,?,? FROM saved_connections WHERE id=?
         ON CONFLICT(connection_id,database_name) DO UPDATE SET engine=excluded.engine,
             table_count=excluded.table_count,view_count=excluded.view_count,function_count=excluded.function_count,
             procedure_count=excluded.procedure_count,object_count=excluded.object_count,updated_at=CURRENT_TIMESTAMP",
        params![required(detail, "name")?,tables,views,functions,procedures,objects,key],
    )?;
    Ok(())
}

pub fn stats(state: &Backend, i: &Value) -> Result<Value> {
    let days = text(i, "range")
        .trim_end_matches('d')
        .parse::<usize>()
        .unwrap_or(7)
        .clamp(1, 365);
    let all = connections::list(state, None)?;
    let db = lock(&state.db)?;
    let summaries: Vec<_> = all
        .as_array()
        .context("连接数据异常")?
        .iter()
        .filter(|c| !matches!(text(c, "engine"), "SSH" | "RDP"))
        .collect();
    let active = summaries.iter().filter(|c| c["open"] == true).count();
    let (total,good,avg):(i64,i64,Option<f64>)=db.query_row("SELECT count(*),coalesce(sum(success),0),avg(duration_ms) FROM workspace_query_runs WHERE executed_at>=datetime('now','localtime','start of day','utc')",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let (databases,tables,objects,bytes):(i64,i64,i64,Option<i64>)=db.query_row("SELECT count(*),coalesce(sum(table_count),0),coalesce(sum(object_count),0),sum(estimated_data_bytes) FROM workspace_database_stats",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
    let recent = rows(
        &db,
        "SELECT json_object('id',id,'connectionId',connection_id,'databaseName',database_name,'sql',sql_text,'title',substr(sql_text,1,60),'success',success,'createdAt',unixepoch(executed_at)*1000) FROM workspace_query_runs ORDER BY id DESC LIMIT 6",
        [],
    )?;
    let mut labels = vec![];
    let mut points = vec![];
    for n in (0..days).rev() {
        let date = chrono::Local::now().date_naive() - chrono::Duration::days(n as i64);
        labels.push(date.format("%m/%d").to_string());
        points.push(db.query_row("SELECT count(*) FROM workspace_query_runs WHERE executed_at>=datetime(?1,'utc') AND executed_at<datetime(?1,'+1 day','utc')",[date.to_string()],|r|r.get::<_,i64>(0))?);
    }
    Ok(
        json!({"activeConnections":active,"savedDatabaseConnections":summaries.len(),"todayQueryCount":total,"todaySuccessfulQueryCount":good,
       "databaseCount":databases,"tableCount":tables,"dataObjectCount":objects,"dataBytes":bytes,"averageLatencyMs":avg,
       "healthScore":if total==0{0}else{good*100/total},"failedQueryRate":if total==0{0.0}else{1.0-good as f64/total as f64},
       "healthStatus":"本地记录","healthSummary":"按本地执行历史统计","trend":{"range":i["range"],"points":points,"labels":labels,"label":format!("最近 {days} 天")},
       "recentQueries":recent,"connectionSummaries":summaries,"updatedAt":chrono::Utc::now().to_rfc3339()}),
    )
}
