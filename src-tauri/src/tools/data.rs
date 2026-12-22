use super::*;
use rusqlite::OptionalExtension;
use std::collections::HashSet;
use std::io::Write;

// 比对索引和行数据只保留在进程临时库。历史记录仅保存选择范围及摘要。
pub(crate) struct Comparison {
    db: Connection,
    source: Value,
    target: Value,
    cols: Vec<String>,
    keys: Vec<usize>,
    meta: Value,
    options: Value,
    counts: Value,
    time: std::time::Instant,
    preview: Option<(String, Vec<String>, Vec<String>)>,
}
impl Comparison {
    pub fn involves(&self, k: i64) -> bool {
        self.source["connectionId"] == k || self.target["connectionId"] == k
    }
}
fn normalized(v: &Value, i: &Value, key: bool) -> Value {
    if let Some(s) = v.as_str() {
        if !key && i["nullEmpty"] == true && s.is_empty() {
            return Value::Null;
        }
        if !key
            && i["dateOnly"] == true
            && s.len() >= 10
            && chrono::NaiveDate::parse_from_str(s.get(..10).unwrap_or(""), "%Y-%m-%d").is_ok()
            && (s.len() == 10 || matches!(s.as_bytes()[10], b'T' | b' '))
        {
            return json!(&s[..10]);
        }
        if i["ignoreCase"] == true {
            return json!(s.to_lowercase());
        }
    }
    if v.is_number() {
        return json!(v.to_string());
    }
    v.clone()
}
fn same(a: &Value, b: &Value, i: &Value) -> bool {
    let tolerance = i["tolerance"].as_f64().unwrap_or(0.);
    let numeric = |v: &Value| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok());
    if tolerance > 0. {
        if let (Some(x), Some(y)) = (numeric(a), numeric(b)) {
            if (x - y).abs() <= tolerance {
                return true;
            }
        }
    }
    normalized(a, i, false) == normalized(b, i, false)
}
pub(super) fn compare(job: &Job, i: &Value) -> Result<Value> {
    let source = &i["source"];
    let target = &i["target"];
    let mut db = Connection::open("")?;
    db.execute_batch("PRAGMA temp_store=FILE; PRAGMA cache_size=-16384; CREATE TABLE r(k TEXT PRIMARY KEY,a TEXT,b TEXT,s TEXT NOT NULL) WITHOUT ROWID")?;
    let mut keys = vec![];
    let mut cols = vec![];
    let mut meta = Value::Null;
    let mut source_id = Value::Null;
    for (n, m) in array(i, "mapping").iter().enumerate() {
        if m["key"] == true {
            keys.push(n)
        }
        cols.push(required(m, "target")?.to_owned());
    }
    ensure!(!keys.is_empty(), "请指定至少一个对比键");
    for (side, location) in [("source", source), ("target", target)] {
        job.check()?;
        let left = side == "source";
        let handle = client(job.state, location)?;
        let data = {
            let mut conn = lock(&handle)?;
            let _watch = job.watch(location, &conn)?;
            let d = conn.kind();
            let actual = transfer::identity(&mut conn, location)?;
            if left {
                source_id = actual;
            } else {
                ensure!(
                    source_id != actual
                        || (d == Dialect::Lite
                            && source_id[1] == ""
                            && source["connectionId"] != target["connectionId"]),
                    "两个连接指向同一张表，请选择不同的表"
                );
            }
            let table = catalog::table(&mut conn, location)?;
            let fields = array(&table, "columns");
            let mut seen = HashSet::new();
            let names = array(i, "mapping")
                .iter()
                .map(|m| {
                    let name = required(m, side)?;
                    ensure!(
                        seen.insert(name) && fields.iter().any(|c| c["name"] == name),
                        "字段 {name} 重复或不存在"
                    );
                    Ok(d.ident(name))
                })
                .collect::<Result<Vec<_>>>()?;
            let (filter, _) = tables::predicate(location, fields, d)?;
            let sql = format!(
                "SELECT {} FROM {}{filter}",
                names.join(","),
                d.table(location)?
            );
            if !left {
                meta = table
            }
            job.progress(
                if left {
                    "读取源数据"
                } else {
                    "读取目标数据"
                },
                0,
                0,
                true,
            )?;
            conn.stream(&sql, 1000)?
        };
        let total = data.rows.len() + data.extra;
        let tx = db.transaction()?;
        let mut count = 0;
        {
            let mut put = tx.prepare("INSERT INTO r(k,a,b,s) VALUES(?,?,?,?)")?;
            let mut get = tx.prepare("SELECT a,b FROM r WHERE k=?")?;
            let mut set = tx.prepare("UPDATE r SET b=?,s=? WHERE k=?")?;
            data.each(|row| {
                job.check()?;
                let mut key = Vec::new();
                for &k in &keys {
                    ensure!(
                        !row[k].is_null() && !row[k].is_object(),
                        "对比键包含空值或二进制，请重新选择"
                    );
                    key.push(normalized(&row[k], i, true));
                }
                let k = serde_json::to_string(&key)?;
                let content = row.to_string();
                if left {
                    put.execute(params![k, content, None::<String>, "source"])
                        .context("源表对比键重复或无法写入临时库")?;
                } else if let Some((old, b)) = get
                    .query_row([&k], |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, Option<String>>(1)?,
                        ))
                    })
                    .optional()?
                {
                    ensure!(b.is_none(), "目标表对比键重复，请重新选择");
                    let a: Value = serde_json::from_str(&old.context("目标表对比键重复")?)?;
                    let status = if (0..cols.len()).all(|n| same(&a[n], &row[n], i)) {
                        "same"
                    } else {
                        "changed"
                    };
                    set.execute(params![content, status, k])?;
                } else {
                    put.execute(params![k, None::<String>, content, "target"])?;
                }
                count += 1;
                if count % 5000 == 0 {
                    job.progress(
                        if left {
                            "建立源表索引"
                        } else {
                            "核对目标记录"
                        },
                        count,
                        total,
                        false,
                    )?;
                }
                Ok(())
            })?;
        }
        tx.commit()?;
        job.progress(
            &format!(
                "{}完成，共 {count} 行",
                if left { "源表" } else { "目标表" }
            ),
            count,
            total,
            true,
        )?;
    }
    db.execute_batch("CREATE INDEX by_status ON r(s,k)")?;
    let mut counts = json!({"source":0,"target":0,"same":0,"changed":0});
    let mut total = 0;
    {
        let mut st = db.prepare("SELECT s,count(*) FROM r GROUP BY s")?;
        let mut rows = st.query([])?;
        while let Some(row) = rows.next()? {
            let n = row.get::<_, i64>(1)?;
            counts[row.get::<_, String>(0)?] = json!(n);
            total += n;
        }
    }
    let result = json!({"success":true,"token":job.key,"total":total,"counts":counts,"message":format!("对比完成，共 {total} 项，差异 {} 项",total-counts["same"].as_i64().unwrap_or(0))});
    let mut store = lock(&job.state.comparisons)?;
    store.retain(|_, h| {
        h.try_lock()
            .map(|c| c.time.elapsed().as_secs() < 1800)
            .unwrap_or(true)
    });
    ensure!(store.len() < 12, "已保留 12 个结果，请先关闭其他对比标签");
    store.insert(
        job.key.clone(),
        Arc::new(Mutex::new(Comparison {
            db,
            source: source.clone(),
            target: target.clone(),
            cols,
            keys,
            meta,
            options: json!({"mapping":i["mapping"],"ignoreCase":i["ignoreCase"],"dateOnly":i["dateOnly"],"nullEmpty":i["nullEmpty"],"tolerance":i["tolerance"]}),
            counts,
            time: std::time::Instant::now(),
            preview: None,
        })),
    );
    Ok(result)
}

fn checked_changes(
    c: &Comparison,
    wanted: &[String],
    d: Dialect,
    mut report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Vec<String>> {
    ensure!(
        !wanted.is_empty() && wanted.len() <= 1000,
        "每次请选择 1 至 1000 项"
    );
    let fields = array(&c.meta, "columns");
    ensure!(
        c.meta["isView"] != true
            && (d != Dialect::My || text(&c.meta, "engine").eq_ignore_ascii_case("InnoDB")),
        "目标必须为支持事务的表"
    );
    let primary = fields
        .iter()
        .filter(|v| v["primary"] == true)
        .map(|v| text(v, "name"))
        .collect::<HashSet<_>>();
    ensure!(
        !primary.is_empty()
            && primary
                .iter()
                .all(|k| c.keys.iter().any(|n| c.cols[*n] == *k)),
        "同步需要包含目标表的完整主键，其他对比键仅供核对"
    );
    let name = d.table(&c.target)?;
    let mut sql = vec![];
    let mut seen = HashSet::new();
    for (index, k) in wanted.iter().enumerate() {
        if index % 25 == 0 {
            report("核对差异记录", index, wanted.len())?;
        }
        ensure!(seen.insert(k), "选择了重复的记录");
        let (a, b, status) = c.db.query_row("SELECT a,b,s FROM r WHERE k=?", [k], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        let parse = |s: Option<String>| -> Result<Value> {
            Ok(serde_json::from_str(s.as_deref().unwrap_or("null"))?)
        };
        let a = parse(a)?;
        let b = parse(b)?;
        ensure!(status != "same", "已一致的记录不需要同步");
        let mut conditions = Vec::new();
        let mut sets = vec![];
        let mut names = vec![];
        let mut values = vec![];
        for (n, col) in c.cols.iter().enumerate() {
            let col_sql = d.ident(col);
            let field = fields
                .iter()
                .find(|v| v["name"] == *col)
                .context("字段不存在")?;
            if !b.is_null() {
                conditions.push(if b[n].is_null() {
                    format!("{col_sql} IS NULL")
                } else {
                    let lit = d.lit(&b[n])?;
                    if d == Dialect::My {
                        format!("BINARY {col_sql}=BINARY {lit}")
                    } else if d == Dialect::Lite {
                        format!("{col_sql} IS {lit} COLLATE BINARY")
                    } else {
                        format!("{col_sql}={lit}")
                    }
                });
            }
            if a.is_null() || field["generated"] == true {
                continue;
            }
            if b.is_null() {
                names.push(col.clone());
                values.push(a[n].clone());
            } else if !c.keys.contains(&n) && !same(&a[n], &b[n], &c.options) {
                sets.push(format!("{col_sql}={}", d.lit(&a[n])?));
            }
        }
        let condition = conditions.join(" AND ");
        sql.push(match status.as_str() {
            "source" => transfer::insert(d, &name, &names, &values)?,
            "target" => format!("DELETE FROM {name} WHERE {condition}"),
            "changed" => {
                ensure!(!sets.is_empty(), "仅键值或生成字段不同，不能直接更新");
                format!("UPDATE {name} SET {} WHERE {condition}", sets.join(","))
            }
            _ => bail!("未知差异"),
        });
    }
    report("变更语句生成完成", sql.len(), wanted.len())?;
    Ok(sql)
}

fn get(state: &Backend, i: &Value) -> Result<Arc<Mutex<Comparison>>> {
    lock(&state.comparisons)?
        .get(required(i, "token")?)
        .cloned()
        .context("对比结果已失效，请重新对比")
}
pub(super) fn results(
    state: &Backend,
    i: &Value,
    mut report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Value> {
    if i["op"] == "close" {
        lock(&state.comparisons)?.remove(required(i, "token")?);
        return Ok(ok());
    }
    let handle = get(state, i)?;
    let mut c = lock(&handle)?;
    c.time = std::time::Instant::now();
    if i["op"] == "plan" {
        let conn = client(state, &c.target)?;
        let db = lock(&conn)?;
        let ids: Vec<String> = serde_json::from_value(i["keys"].clone())?;
        let steps = checked_changes(&c, &ids, db.kind(), report)?;
        let token = uuid::Uuid::new_v4().to_string();
        let res = json!({"success":true,"sql":steps.join(";\n")+";","planId":token,"count":ids.len(),"target":c.target});
        c.preview = Some((token, ids, steps));
        return Ok(res);
    }
    let status = text(i, "status");
    let keyword = text(i, "search");
    let predicate = match status {
        "" => "?1=''",
        "diff" => "s IN ('changed','source','target') AND ?1='diff'",
        "target" | "source" | "same" | "changed" => "s=?1",
        _ => bail!("无法识别的筛选状态"),
    };
    let filter = format!(
        " FROM r WHERE {predicate} AND (?2='' OR instr(lower(k||coalesce(a,'')||coalesce(b,'')),lower(?2))>0)"
    );
    let args = params![status, keyword];
    let select = format!("SELECT k,a,b,s{filter} ORDER BY k");
    if i["op"] == "export" {
        let Some(path) = rfd::FileDialog::new()
            .set_file_name("数据对比.csv")
            .save_file()
        else {
            return Ok(files::cancel());
        };
        let mut output = tempfile::NamedTempFile::new_in(path.parent().context("未选择目录")?)?;
        output.write_all(&[239, 187, 191])?;
        let mut csv = csv::Writer::from_writer(output.as_file_mut());
        let mut header = vec!["对比键".to_owned(), "状态".into()];
        for (side, field) in [("源端", "source"), ("目标端", "target")] {
            for col in array(&c.options, "mapping") {
                header.push(format!("{side} · {}", text(col, field)));
            }
        }
        csv.write_record(header)?;
        let mut st = c.db.prepare(&select)?;
        let mut rows = st.query(args)?;
        let mut exported = 0;
        while let Some(row) = rows.next()? {
            let mut fields = vec![row.get::<_, String>(0)?];
            let label = match row.get::<_, String>(3)?.as_str() {
                "source" => "仅源端",
                "target" => "仅目标端",
                "same" => "一致",
                _ => "不同",
            }
            .to_owned();
            fields.push(label);
            for n in [1, 2] {
                if let Some(s) = row.get::<_, Option<String>>(n)? {
                    let v: Vec<Value> = serde_json::from_str(&s)?;
                    fields.extend(v.into_iter().map(|value| value.to_string()));
                } else {
                    fields.resize(fields.len() + c.cols.len(), String::new());
                }
            }
            csv.write_record(fields)?;
            exported += 1;
            if exported % 500 == 0 {
                report("正在导出差异记录", exported, 0)?;
            }
        }
        csv.flush()?;
        drop(csv);
        output.persist(&path)?;
        files::remember(state, &path)?;
        return Ok(
            json!({"success":true,"filePath":path,"message":format!("已导出 {exported} 条记录")}),
        );
    }
    let count: i64 = if keyword.is_empty() {
        ["same", "source", "target", "changed"]
            .into_iter()
            .filter(|s| status.is_empty() || status == *s || status == "diff" && *s != "same")
            .map(|s| c.counts[s].as_i64().unwrap_or_default())
            .sum()
    } else {
        c.db.query_row(&format!("SELECT COUNT(*){filter}"), args, |r| r.get(0))?
    };
    let offset = i["offset"].as_u64().unwrap_or(0);
    let rows = store::rows(
        &c.db,
        &format!(
            "SELECT json_object('key',k,'source',json(a),'target',json(b),'status',s) FROM ({select} LIMIT 100 OFFSET {offset})"
        ),
        args,
    )?;
    Ok(json!({"success":true,"total":count,"rows":rows}))
}

pub(super) fn apply(job: &Job, i: &Value) -> Result<Value> {
    let handle = get(job.state, i)?;
    let mut c = lock(&handle)?;
    let (plan, ids, steps) = c.preview.take().context("请重新生成同步计划")?;
    ensure!(
        plan == required(i, "planId")? && i["acknowledged"] == true,
        "请确认当前同步计划"
    );
    let conn = client(job.state, &c.target)?;
    let mut db = lock(&conn)?;
    let _watch = job.watch(&c.target, &db)?;
    let d = db.kind();
    ensure!(
        steps
            == checked_changes(&c, &ids, d, |msg, n, total| {
                job.check()?;
                job.progress_in(msg, n, total, false, "rows")
            })?,
        "计划已变化，请重新生成"
    );
    transfer::transaction(&mut db, |db| {
        ensure!(
            catalog::table(db, &c.target)? == c.meta,
            "目标表结构变化，请重新对比"
        );
        for (n, sql) in steps.iter().enumerate() {
            job.check()?;
            ensure!(
                db.exec(sql, 0)?.affected == 1,
                "第 {} 项目标已变化或未写入，整批回滚",
                n + 1
            );
            if n % 100 == 0 || n + 1 == steps.len() {
                job.progress_in("正在同步", n + 1, steps.len(), false, "rows")?;
            }
        }
        job.check()
    })?;
    drop(c);
    lock(&job.state.comparisons)?.remove(required(i, "token")?);
    Ok(json!({"success":true,"message":format!("已提交 {} 项变更，请重新对比",steps.len())}))
}
