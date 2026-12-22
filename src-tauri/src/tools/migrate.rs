use super::*;
use engine::Dialect::*;
use std::collections::HashSet;
use structure::fingerprint;

fn location(base: &Value, pair: &Value, k: &str) -> Result<Value> {
    let mut v = base.clone();
    v["tableName"] = json!(required(pair, k)?);
    Ok(v)
}
fn mapped_type(c: &mut Value, d: Dialect) -> Result<()> {
    let ty = text(c, "type");
    let next = match ty {
        "BIGINT" | "INT8" => {
            if d == Lite {
                "INTEGER"
            } else {
                "BIGINT"
            }
        }
        "INT" | "INT4" | "INTEGER" | "SMALLINT" | "MEDIUMINT" | "TINYINT" => "INTEGER",
        "FLOAT" | "DOUBLE" | "DOUBLE PRECISION" | "REAL" => {
            if d == Pg {
                "DOUBLE PRECISION"
            } else if d == My {
                "DOUBLE"
            } else {
                "REAL"
            }
        }
        "BOOLEAN" | "BOOL" => "BOOLEAN",
        "DATE" => "DATE",
        "TIME" => "TIME",
        "TIMESTAMP" | "DATETIME" => {
            if d == My {
                "DATETIME"
            } else {
                "TIMESTAMP"
            }
        }
        "CHAR" | "VARCHAR" if !text(c, "length").is_empty() => ty,
        "VARCHAR" | "TEXT" | "CHAR" | "CLOB" | "LONGTEXT" | "MEDIUMTEXT" | "JSON" | "JSONB"
        | "UUID" => {
            if d == My {
                "LONGTEXT"
            } else {
                "TEXT"
            }
        }
        "DECIMAL" | "NUMERIC" => "DECIMAL",
        "BLOB" | "BYTEA" | "BINARY" | "VARBINARY" => {
            if d == Pg {
                "BYTEA"
            } else {
                "BLOB"
            }
        }
        _ => bail!("无法自动转换类型 {ty}，请先建立目标表"),
    };
    c["type"] = json!(next);
    if !matches!(text(c, "type"), "TIMESTAMP" | "DATETIME" | "TIME" | "DATE") {
        c["mode"] = json!("none");
    }
    c["autoIncrement"] = json!(false);
    if d == Lite {
        c["comment"] = json!("");
    }
    Ok(())
}
fn target_stamp(table: &Value) -> String {
    fingerprint(&json!([table["columns"], table["engine"], table["isView"]]))
}

fn check_target_name(requested: &str, actual: Option<&str>, case_mode: i64) -> Result<()> {
    if let Some(name) = actual {
        ensure!(name == requested, "目标表名不一致：指定 {requested}，实际为 {name}。请明确选择目标表");
    } else if case_mode == 1 && requested != requested.to_lowercase() {
        bail!("目标 MySQL lower_case_table_names=1，无法保留表名 {requested}，将保存为 {}。请更换目标库或明确指定小写目标表名", requested.to_lowercase());
    }
    Ok(())
}

#[test]
fn target_name_requires_exact_case() {
    assert!(check_target_name("OrderID", None, 0).is_ok());
    assert!(check_target_name("OrderID", None, 1).is_err());
    assert!(check_target_name("OrderID", Some("orderid"), 1).is_err());
    assert!(check_target_name("orderid", Some("orderid"), 1).is_ok());
}

fn prepare(
    state: &Backend,
    i: &Value,
    pair: &Value,
    started: std::time::Instant,
    origins: &mut HashSet<Value>,
    targets: &mut HashSet<Value>,
    mysql_case: &mut Option<i64>,
    mut stage: impl FnMut(&str) -> Result<()>,
) -> Result<Value> {
    let a = location(&i["source"], pair, "source")?;
    let b = location(&i["target"], pair, "target")?;
    stage(&format!("读取源表结构 · {}", text(pair, "source")))?;
    let from = client(state, &a)?;
    let (src, dialect, source) = {
        let mut db = lock(&from)?;
        let _watch = watch::Watch::preflight(state, i, &a, &db, started)?;
        (
            transfer::identity(&mut db, &a)?,
            db.kind(),
            designer::inspect(&mut db, &a)?,
        )
    };
    stage(&format!("核对目标表 · {}", text(pair, "target")))?;
    let to = client(state, &b)?;
    let mut db = lock(&to)?;
    let _watch = watch::Watch::preflight(state, i, &b, &db, started)?;
    let d = db.kind();
    let dst = transfer::identity(&mut db, &b)?;
    ensure!(
        src != dst || (d == Lite && src[1] == "" && !Arc::ptr_eq(&from, &to)),
        "拒绝向源表自身传输"
    );
    if !(d == Lite && src[1] == "" && !Arc::ptr_eq(&from, &to)) {
        origins.insert(src);
        targets.insert(dst);
        ensure!(
            origins.is_disjoint(targets),
            "传输的目标同时是另一项的源表，请拆分为独立任务"
        );
    }
    let existing = catalog::fields(&mut db, &b, true)?.into_values().next();
    let requested = required(&b, "tableName")?;
    if d == My && existing.is_none() && requested.chars().any(char::is_uppercase) && mysql_case.is_none() {
        *mysql_case = Some(db.exec("SELECT @@lower_case_table_names", 1)?.count()?);
    }
    check_target_name(requested, existing.as_ref().map(|t| text(t, "name")), mysql_case.unwrap_or(0))?;
    let generated = array(&source["design"], "columns")
        .iter()
        .filter(|c| c["generated"] == true)
        .map(|c| text(c, "name"))
        .collect::<Vec<_>>();
    let mut draft = source["design"].clone();
    draft["tableName"] = b["tableName"].clone();
    let mut ddl = vec![];
    if let Some(t) = &existing {
        ensure!(
            i["content"] != "structure",
            "目标表已存在，结构变更请使用结构对比"
        );
        ensure!(
            t["isView"] != true && (d != My || text(t, "engine").eq_ignore_ascii_case("innodb")),
            "目标表需支持事务"
        );
    } else {
        ensure!(i["content"] != "data", "仅数据模式需要已有目标表");
        let clauses = if generated.is_empty() || (d == My && dialect == My) {
            Default::default()
        } else {
            let names = generated.join("、");
            ensure!(
                d == dialect,
                "生成列 {names} 不支持跨引擎转换，请先在目标库建表并使用仅数据模式"
            );
            generated::clauses(d, text(&source, "source"), &generated)
                .with_context(|| format!("生成列 {names} 无法自动建表，请核对源表定义"))?
        };
        for c in draft["columns"].as_array_mut().context("没有源字段")? {
            if c["generated"] == true {
                c["mode"] = json!("none");
                continue;
            }
            if d != dialect {
                mapped_type(c, d)?;
            }
            if d != My || dialect != My {
                designer::normalize_default(d, c)?;
            }
        }
        if i["foreignKeys"] != true {
            draft["foreignKeys"] = json!([]);
        }
        for fk in draft["foreignKeys"]
            .as_array_mut()
            .context("缺少外键元数据")?
        {
            if let Some(other) = array(i, "pairs")
                .iter()
                .find(|p| p["source"] == fk["referencedTable"])
            {
                fk["referencedTable"] = other["target"].clone();
            }
            if d == My && a["tableName"] != b["tableName"] {
                fk["name"] = json!(format!(
                    "nx_fk_{:.48}",
                    fingerprint(&json!([b["tableName"], fk["name"]]))
                ));
            }
        }
        if i["indexes"] == false {
            draft["indexes"] = json!([]);
        }
        if d == My {
            draft["tableEngine"] = json!("InnoDB");
        }
        if d == Lite {
            draft["tableComment"] = json!("");
        }
        ddl = if d == My && dialect == My {
            native::mysql(&source, &draft, &b, i["indexes"] != false)?
        } else {
            designer::create_with_generated(d, &b, &draft, false, &clauses)?
        };
    }
    let depends = if existing.is_some() {
        designer::inspect(&mut db, &b)?["design"]["foreignKeys"].clone()
    } else {
        draft["foreignKeys"].clone()
    };
    let dependencies = depends
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| f["referencedTable"].clone())
        .collect::<Vec<_>>();
    let fields = array(&source["design"], "columns");
    let mut mapping = array(pair, "mapping").to_vec();
    if pair.get("mapping").is_none() {
        mapping = fields
            .iter()
            .filter(|c| c["generated"] != true)
            .map(|c| json!({"source":c["name"],"target":c["name"]}))
            .collect();
    }
    ensure!(!mapping.is_empty(), "请至少映射一个字段");
    let dest = existing.as_ref().unwrap_or(&draft);
    let mut seen = HashSet::new();
    for m in &mapping {
        let old = required(m, "source")?;
        let new = required(m, "target")?;
        ensure!(
            fields.iter().any(|c| c["name"] == old),
            "源字段 {old} 不存在"
        );
        ensure!(
            seen.insert(new)
                && array(dest, "columns")
                    .iter()
                    .any(|c| c["name"] == new && c["generated"] != true),
            "目标字段 {new} 无法写入、重复或不存在"
        );
    }
    let keys = array(dest, "columns")
        .iter()
        .filter(|v| v["primary"] == true || v["primaryKey"] == true)
        .map(|c| text(c, "name"))
        .collect::<Vec<_>>();
    if matches!(text(i, "strategy"), "update" | "upsert") {
        ensure!(
            existing.is_some() && !keys.is_empty() && keys.iter().all(|k| seen.contains(k)),
            "更新需要已有目标表及完整主键映射"
        );
    }
    let (filter, _) = tables::predicate(pair, fields, dialect)?;
    let cols = mapping
        .iter()
        .map(|m| dialect.ident(text(m, "source")))
        .collect::<Vec<_>>();
    let sql = format!(
        "SELECT {} FROM {}{filter}",
        cols.join(","),
        dialect.table(&a)?
    );
    Ok(
        json!({"depends":dependencies,"source":a,"target":b,"mapping":mapping,"ddl":ddl,"sql":sql,"keys":keys,"strategy":i["strategy"],"content":i["content"],
        "targetStamp":target_stamp(dest),"conversion":dialect!=d&&existing.is_none(),"exists":existing.is_some(),"generatedColumns":array(dest,"columns").iter().filter(|c| c["generated"]==true).map(|c|text(c,"name")).collect::<Vec<_>>()}),
    )
}
pub(super) fn plan(
    state: &Backend,
    i: &Value,
    mut report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Value> {
    ensure!(
        matches!(
            text(i, "strategy"),
            "append" | "replace" | "upsert" | "update"
        ),
        "请选择写入方式"
    );
    ensure!(
        matches!(text(i, "content"), "structure" | "data" | "both"),
        "请选择传输内容"
    );
    let mut list = vec![];
    let mut dest = HashSet::new();
    let mut origins = HashSet::new();
    let mut mysql_case = None;
    let mut targets = HashSet::new();
    let started = std::time::Instant::now();
    let pairs = array(i, "pairs");
    for (index, pair) in pairs.iter().enumerate() {
        ensure!(
            dest.insert(required(pair, "target")?.to_lowercase()),
            "多个源表指向同一个目标表"
        );
        list.push(
            prepare(
                state,
                i,
                pair,
                started,
                &mut origins,
                &mut targets,
                &mut mysql_case,
                |message| report(message, index, pairs.len()),
            )
            .with_context(|| format!("表 {} 预检查失败", text(pair, "source")))?,
        );
    }
    ensure!(!list.is_empty(), "请选择数据表");
    let list = native::dependency_order(list)?;
    report("表检查完成，正在生成计划", list.len(), pairs.len())?;
    // 只执行后台生成的计划，客户端只需传回随机标识。
    let preview = json!({"success":true,"planId":uuid::Uuid::new_v4().to_string(),"steps":list});
    let cached = Arc::new(preview.clone());
    let mut plans = lock(&state.transfer_plans)?;
    if plans.len() >= 32 {
        plans.pop_front();
    }
    plans.push_back(cached);
    Ok(preview)
}
fn write(job: &Job, step: &Value, batch: usize) -> Result<usize> {
    let from = client(job.state, &step["source"])?;
    let to = client(job.state, &step["target"])?;
    let name = required(&step["target"], "tableName")?;
    job.check()?;
    // 同一 SQLite 句柄不能同时读取和写入，先缓存源结果。
    let same = Arc::ptr_eq(&from, &to);
    let mut source = if !same && step["content"] != "structure" {
        Some(lock(&from)?)
    } else {
        None
    };
    let _source_watch = source
        .as_ref()
        .map(|db| job.watch(&step["source"], db))
        .transpose()?;
    let cached = if same && step["content"] != "structure" {
        let mut db = lock(&from)?;
        let _watch = job.watch(&step["source"], &db)?;
        Some(db.stream(required(step, "sql")?, batch)?)
    } else {
        None
    };
    job.check()?;
    let mut db = lock(&to)?;
    let _target_watch = job.watch(&step["target"], &db)?;
    let d = db.kind();
    let table = d.table(&step["target"])?;
    let total = cached
        .as_ref()
        .map_or(0, |data| data.rows.len() + data.extra);
    let names = array(step, "mapping")
        .iter()
        .map(|m| text(m, "target").to_string())
        .collect::<Vec<_>>();
    let keys = array(step, "keys");
    let mut count = 0;
    let create = |db: &mut Db| -> Result<()> {
        for sql in array(step, "ddl") {
            db.command(sql.as_str().context("建表语句缺失")?)?;
        }
        Ok(())
    };
    if d == My && step["exists"] != true {
        create(&mut db)?;
        job.progress(
            &format!("目标表 {name} 已创建，数据回滚不会撤销建表"),
            0,
            total,
            true,
        )?;
    }
    let result = transfer::transaction(&mut db, |db| {
        if d != My {
            create(db)?
        }
        let meta = catalog::table(db, &step["target"])?;
        check_target_name(name, Some(text(&meta, "name")), 0)?;
        if step["content"] == "structure" {
            return job.check();
        }
        ensure!(
            step["exists"] != true || target_stamp(&meta) == step["targetStamp"],
            "传输期间目标表结构已变化"
        );
        let strategy = text(step, "strategy");
        let mut pending = vec![];
        let mut bytes = 0;
        let merge = matches!(strategy, "update" | "upsert");
        let stage = d.ident(&format!("nx_{}", uuid::Uuid::new_v4().simple()));
        let dest = if merge { &stage } else { &table };
        let cols = names.iter().map(|c| d.ident(c)).collect::<Vec<_>>();
        let key_cols = cols
            .iter()
            .enumerate()
            .filter(|(n, _)| keys.iter().any(|k| k == &names[*n]))
            .map(|(_, v)| v.clone())
            .collect::<Vec<_>>();
        if merge {
            let sql = format!(
                "CREATE TEMPORARY TABLE {stage} AS SELECT {} FROM {table} WHERE 1=0",
                cols.join(",")
            );
            db.command(&sql)?;
            if d != My {
                db.command(&format!(
                    "CREATE UNIQUE INDEX {} ON {stage} ({})",
                    d.ident(&format!("nk_{}", uuid::Uuid::new_v4().simple())),
                    key_cols.join(",")
                ))?;
            }
        }
        let prefix = format!(
            "INSERT INTO {dest} ({}) VALUES ",
            names
                .iter()
                .map(|s| d.ident(s))
                .collect::<Vec<_>>()
                .join(",")
        );
        let flush = |db: &mut Db, values: &mut Vec<String>| -> Result<()> {
            if !values.is_empty() {
                let inserted = db
                    .exec(&format!("{prefix}{}", values.join(",")), 0)?
                    .affected;
                ensure!(
                    inserted == values.len() as u64,
                    "批次写入数量不符，当前表回滚"
                );
                values.clear();
            }
            Ok(())
        };
        job.progress(&format!("正在写入 {name}"), 0, total, false)?;
        let mut read = 0;
        let mut consume = |row: &Value| -> Result<()> {
            if read == 0 && strategy == "replace" && step["exists"] == true {
                job.check()?;
                db.command(&format!("DELETE FROM {table}"))?;
            }
            job.check()?;
            let values = row
                .as_array()
                .context("记录格式错误")?
                .iter()
                .enumerate()
                .map(|(n, v)| {
                    let mut val = v.clone();
                    if let Some(s) = v.as_str() {
                        match text(&step["mapping"][n], "convert") {
                            "trim" => val = json!(s.trim()),
                            "null" if s.is_empty() => val = Value::Null,
                            "upper" => val = json!(s.to_uppercase()),
                            "lower" => val = json!(s.to_lowercase()),
                            "date" => {
                                val = json!(
                                    chrono::NaiveDate::parse_from_str(
                                        s.get(..10).unwrap_or(""),
                                        "%Y-%m-%d"
                                    )?
                                    .to_string()
                                )
                            }
                            _ => (),
                        }
                    }
                    d.lit(&val)
                })
                .collect::<Result<Vec<_>>>()?;
            if merge {
                for (n, col) in names.iter().enumerate() {
                    if keys.iter().any(|k| k == col) {
                        ensure!(values[n] != "NULL", "主键不能为空");
                    }
                }
            }
            let group = format!("({})", values.join(","));
            bytes += group.len();
            pending.push(group);
            count += 1;
            if pending.len() >= batch || bytes > 512 * 1024 {
                flush(db, &mut pending)?;
                bytes = 0;
            }
            read += 1;
            if read % batch == 0 {
                job.progress(&format!("正在写入 {name}"), read, total, false)?;
            }
            Ok(())
        };
        if let Some(data) = cached {
            data.each(&mut consume)?;
        } else {
            source
                .as_mut()
                .context("源端不可用")?
                .visit(required(step, "sql")?, &mut consume)?;
        }
        ensure!(
            strategy != "replace" || step["exists"] != true || read > 0,
            "源数据为空，拒绝清空目标表"
        );
        job.check()?;
        flush(db, &mut pending)?;
        if merge {
            let condition = key_cols
                .iter()
                .map(|k| format!("t.{k}=s.{k}"))
                .collect::<Vec<_>>()
                .join(" AND ");
            let sets = cols
                .iter()
                .filter(|c| !key_cols.contains(c))
                .map(|c| format!("{}{c}=s.{c}", if d == My { "t." } else { "" }))
                .collect::<Vec<_>>()
                .join(", ");
            if d == My {
                ensure!(
                    db.exec(
                        &format!(
                            "SELECT 1 FROM {stage} GROUP BY {} HAVING COUNT(*)>1 LIMIT 1",
                            key_cols.join(",")
                        ),
                        1
                    )?
                    .rows
                    .is_empty(),
                    "源记录映射后主键重复"
                );
            }
            if strategy == "update" {
                count = db
                    .exec(
                        &format!("SELECT COUNT(*) FROM {table} t JOIN {stage} s ON {condition}"),
                        1,
                    )?
                    .count()? as usize;
            }
            if !sets.is_empty() {
                let sql = if d == My {
                    format!("UPDATE {table} t JOIN {stage} s ON {condition} SET {sets}")
                } else {
                    format!("UPDATE {table} AS t SET {sets} FROM {stage} AS s WHERE {condition}")
                };
                db.command(&sql)?;
            }
            job.check()?;
            if strategy == "upsert" {
                db.command(&format!("INSERT INTO {table} ({}) SELECT {} FROM {stage} s WHERE NOT EXISTS (SELECT 1 FROM {table} t WHERE {condition})",cols.join(","),cols.join(",")))?;
            }
            db.command(&format!(
                "DROP {}TABLE {stage}",
                if d == My { "TEMPORARY " } else { "" }
            ))?;
        }
        if d == Pg && read > 0 && strategy != "update" {
            for col in array(&meta, "columns")
                .iter()
                .filter(|c| c["auto"] == true && names.iter().any(|k| c["name"] == *k))
            {
                let seq = format!(
                    "pg_get_serial_sequence({},{})::regclass",
                    Pg.lit(&json!(table))?,
                    Pg.lit(&col["name"])?
                );
                db.command(&format!("LOCK TABLE {table} IN SHARE ROW EXCLUSIVE MODE"))?;
                db.command(&format!("SELECT setval(seq,hi,true) FROM (SELECT {seq} seq,MAX({})::bigint hi FROM {table}) v WHERE seq IS NOT NULL AND hi>0 AND (pg_sequence_last_value(seq) IS NULL OR pg_sequence_last_value(seq)<hi)",Pg.ident(text(col,"name"))))?;
            }
        }
        job.progress(&format!("校验写入结果 · {name}"), read, total, false)?;
        if d == Lite {
            ensure!(
                db.exec("PRAGMA foreign_key_check", 1)?.rows.is_empty(),
                "外键检查失败"
            );
        }
        job.check()
    });
    if d == My && step["exists"] != true {
        result.with_context(|| {
            format!("目标表 {name} 已创建，请核对内容后选择仅数据重试，避免删除并发写入")
        })?;
    } else {
        result?;
    }
    Ok(count)
}
pub(super) fn run(job: &Job, i: &Value) -> Result<Value> {
    job.check()?;
    ensure!(i["acknowledged"] == true, "请先确认传输计划");
    let plan_id = required(i, "planId")?;
    let preview = lock(&job.state.transfer_plans)?
        .iter()
        .find(|p| p["planId"] == plan_id)
        .cloned()
        .context("预览计划已释放，请重新预览")?;
    let mut reconfigure = false;
    let mut committed = vec![];
    let mut failed = vec![];
    let mut sum = 0;
    let steps = array(&preview, "steps");
    let batch = i["batchSize"].as_u64().unwrap_or(1000).clamp(1, 10000) as usize;
    for (index, step) in steps.iter().enumerate() {
        if let Err(err) = job.check() {
            failed.push(err.to_string());
            break;
        }
        let name = text(&step["target"], "tableName");
        if let Some(sender) = &job.events {
            let _ = sender.send(json!({"tableIndex":index+1,"tableTotal":steps.len(),"message":format!("准备目标表 · {name}"),"current":0,"total":0}));
        }
        let outcome = loop {
            let result = write(job, step, batch);
            let Err(ref error) = result else { break result };
            if i["onError"] != "pause" || job.check().is_err() {
                break result;
            }
            let Some(sender) = &job.events else {
                break result;
            };
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            lock(&job.state.decisions)?.insert(job.key.clone(), tx);
            let sent=sender.send(json!({"waiting":true,"message":format!("{name} 未提交，请核对后选择修改配置、按原计划重试、跳过或停止。{error:#}"),"current":index,"total":steps.len(),"unit":"tables"})).is_ok();
            let choice = loop {
                if !sent || job.check().is_err() {
                    break None;
                }
                match rx.recv_timeout(std::time::Duration::from_millis(200)) {
                    Ok(v) => break Some(v),
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break None,
                    _ => (),
                }
            };
            lock(&job.state.decisions)?.remove(&job.key);
            let _ = sender.send(json!({"waiting":false,"message":"正在核对处理结果"}));
            match choice.as_deref() {
                Some("retry") => continue,
                Some("skip") => break result,
                Some("reconfigure") => {
                    reconfigure = true;
                    break result;
                }
                _ => {
                    job.stop.store(true, Ordering::Release);
                    break result;
                }
            }
        };
        match outcome {
            Ok(n) => {
                sum += n;
                committed.push(name);
                // 与进度日志一起保存，重启后可以只选择尚未提交的源表。
                {
                    let mut entry = lock(&job.entry)?;
                    entry["committed"] = json!(committed);
                    entry["remaining"] = json!(
                        steps
                            .iter()
                            .filter(|t| !committed.contains(&text(&t["target"], "tableName")))
                            .map(|t| text(&t["source"], "tableName"))
                            .collect::<Vec<_>>()
                    );
                }
                job.progress_in(
                    &format!("{name} 已提交 · {n} 行"),
                    index + 1,
                    steps.len(),
                    true,
                    "tables",
                )?;
            }
            Err(e) => {
                let message = format!("{name} 执行失败 · {e:#}");
                failed.push(message.clone());
                job.progress_in(&message, index + 1, steps.len(), true, "tables")?;
                if reconfigure || !matches!(text(i, "onError"), "skip" | "pause") || job.check().is_err() {
                    break;
                }
            }
        }
    }
    let remaining = steps
        .iter()
        .filter(|t| !committed.contains(&text(&t["target"], "tableName")))
        .map(|t| text(&t["source"], "tableName"))
        .collect::<Vec<_>>();
    let success = committed.len() == steps.len();
    let cancelled = !success && job.stop.load(Ordering::Acquire);
    Ok(
        json!({"success":success,"canceled":cancelled,"reconfigure":reconfigure,"partial":!success&&!committed.is_empty(),"committed":committed,"remaining":remaining,"errors":failed,"rows":sum,
        "message":format!("{}，已提交 {}/{} 张表，处理 {sum} 行。{}",
        if success{"传输完成"}else if cancelled{"已取消"}else{"传输未完成"},committed.len(),steps.len(),
        failed.first().map(String::as_str).unwrap_or(if success{""}else{"请核对目标状态"}))}),
    )
}
