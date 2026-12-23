use crate::*;
use engine::{
    Db,
    Dialect::{self, *},
};
use rfd::FileDialog;
use std::{fs, io::Write, path::Path};
use tauri::ipc::Channel;
pub(crate) mod rows;

#[derive(Debug)]
pub(crate) struct Uncertain(pub &'static str);

impl std::fmt::Display for Uncertain {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}结果未确认，请核对目标数据后再决定是否重试", self.0)
    }
}

pub(crate) fn transaction<T>(db: &mut Db, op: impl FnOnce(&mut Db) -> Result<T>) -> Result<T> {
    observed_transaction(db, |_| (), op)
}

pub(crate) fn observed_transaction<T>(
    db: &mut Db,
    show: impl Fn(&str),
    op: impl FnOnce(&mut Db) -> Result<T>,
) -> Result<T> {
    show("BEGIN");
    db.command("BEGIN")?;
    match op(db) {
        Ok(v) => {
            show("COMMIT");
            if let Err(e) = db.command("COMMIT") {
                show("ROLLBACK");
                let _ = db.command("ROLLBACK");
                return Err(e.context(Uncertain("COMMIT")));
            }
            Ok(v)
        }
        Err(e) => {
            show("ROLLBACK");
            if let Err(rollback) = db.command("ROLLBACK") {
                return Err(e
                    .context(format!("回滚失败 · {rollback:#}"))
                    .context(Uncertain("ROLLBACK")));
            }
            Err(e)
        }
    }
}

pub(crate) fn insert(d: Dialect, name: &str, cols: &[String], row: &[Value]) -> Result<String> {
    ensure!(
        !cols.is_empty() && cols.len() == row.len(),
        "字段数量与记录不匹配"
    );
    let keys = cols.iter().map(|s| d.ident(s)).collect::<Vec<_>>();
    let vals = row.iter().map(|v| d.lit(v)).collect::<Result<Vec<_>>>()?;
    Ok(format!(
        "INSERT INTO {name} ({}) VALUES ({})",
        keys.join(","),
        vals.join(",")
    ))
}

pub fn copy_page(state: &Backend, i: &Value) -> Result<Value> {
    let a = i["sourceConnectionId"].as_i64().context("缺少源连接")?;
    let b = i["targetConnectionId"].as_i64().context("缺少目标连接")?;
    let from = required(i, "sourceDatabaseName")?;
    let to = required(i, "targetDatabaseName")?;
    let name = required(i, "sourceTableName")?;
    let target = required(i, "targetTableName")?;
    ensure!(
        i["offset"].as_u64().unwrap_or(0) == 0,
        "传输按整表事务执行，请从头开始"
    );
    let source = state.client(a, from, false)?;
    let dest = state.client(b, to, false)?;
    let src = json!({"schemaName":i["sourceSchemaName"],"tableName":name});
    let dst = json!({"schemaName":i["targetSchemaName"],"tableName":target});
    let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let key = required(i, "taskId")?;
    {
        let mut tasks = lock(&state.transfers)?;
        ensure!(!tasks.contains_key(key), "重复任务");
        tasks.insert(key.into(), cancelled.clone());
    }
    let result = copy_table(
        &source,
        &dest,
        &src,
        &dst,
        i["clearFirst"] == true,
        i["limit"].as_u64().unwrap_or(1000).clamp(1, 10000) as usize,
        &cancelled,
    );
    lock(&state.transfers)?.remove(key);
    result
}

// 两个 ID 可能指向同一张表。根据数据库实际返回的库、表及服务端信息判断。
pub(crate) fn identity(db: &mut Db, i: &Value) -> Result<Value> {
    let base = database_identity(db, i)?;
    Ok(table_identity(&base, db.kind(), required(i, "tableName")?))
}

pub(crate) fn table_identity(base: &[Value], dialect: Dialect, table: &str) -> Value {
    let mut key = base.to_vec();
    key.push(match dialect {
        Lite => json!(table.to_ascii_lowercase()),
        My => json!(table.to_lowercase()),
        Pg => json!(table),
    });
    Value::Array(key)
}

pub(crate) fn database_identity(db: &mut Db, i: &Value) -> Result<Vec<Value>> {
    Ok(match db.kind() {
        Lite => {
            let file = db.exec("PRAGMA database_list", 1)?.rows[0][2].clone();
            let path = file.as_str().unwrap_or_default();
            #[cfg(unix)]
            if !path.is_empty() {
                use std::os::unix::fs::MetadataExt;
                let m = fs::metadata(path)?;
                return Ok(vec![json!("sqlite"), json!(m.dev()), json!(m.ino())]);
            }
            vec![json!("sqlite"), json!(path.to_lowercase())]
        }
        My => vec![
            json!("mysql"),
            json!(
                db.exec("SELECT @@hostname,@@port,lower(database())", 1)?
                    .rows
            ),
        ],
        Pg => vec![
            json!("pg"),
            json!(
                db.exec(
                    "SELECT current_database(),inet_server_addr(),inet_server_port()",
                    1
                )?
                .rows
            ),
            json!(i["schemaName"].as_str().unwrap_or("public")),
        ],
    })
}

fn copy_table(
    source: &Mutex<Db>,
    dest: &Mutex<Db>,
    src: &Value,
    dst: &Value,
    clear: bool,
    batch_size: usize,
    stop: &std::sync::atomic::AtomicBool,
) -> Result<Value> {
    let check = || {
        ensure!(
            !stop.load(std::sync::atomic::Ordering::Acquire),
            "本表传输已取消"
        );
        Ok::<_, anyhow::Error>(())
    };
    let (src_id, source_kind, source_types, data) = {
        let mut db = lock(source)?;
        let id = identity(&mut db, src)?;
        let table = db.kind().table(src)?;
        check()?;
        // 清空目标前完成单次源读取，避免 OFFSET 漂移，超出内存页的记录写入匿名临时文件。
        let fields = catalog::table(&mut db, src)?;
        let source_fields = array(&fields, "columns")
            .iter()
            .filter(|f| f["generated"] != true)
            .collect::<Vec<_>>();
        let columns = source_fields
            .iter()
            .map(|f| rows::projection(db.kind(), f))
            .collect::<Vec<_>>();
        let types = source_fields
            .iter()
            .map(|f| rows::column_type(f).to_owned())
            .collect::<Vec<_>>();
        ensure!(!columns.is_empty(), "源表没有可复制字段");
        let mut data = rows::cache(
            &mut db,
            &format!("SELECT {} FROM {table}", columns.join(",")),
            batch_size,
            &check,
        )?;
        data.names = source_fields
            .iter()
            .map(|f| text(f, "name").to_owned())
            .collect();
        (id, db.kind(), types, data)
    };
    let mut db = lock(dest)?;
    let d = db.kind();
    let dst_id = identity(&mut db, dst)?;
    ensure!(
        src_id != dst_id || (d == Lite && src_id[1] == "" && !std::ptr::eq(source, dest)),
        "源表与目标表相同，已阻止传输"
    );
    let table = d.table(dst)?;
    let meta = catalog::table(&mut db, dst)?;
    ensure!(
        meta["isView"] != true && (d != My || text(&meta, "engine").eq_ignore_ascii_case("innodb")),
        "请选择支持事务的目标表"
    );
    let names = data.names.clone();
    let count = data.rows.len() + data.extra;
    check()?;
    if count == 0 {
        return Ok(
            json!({"success":true,"writtenRows":0,"readRows":0,"nextOffset":0,"done":true,
            "emptySource":true,"message":"源查询无数据，已自动跳过数据传输"}),
        );
    }
    let fields = rows::writable_fields(&meta, &names)?;
    ensure!(names.len() == source_types.len(), "源字段数量已变化");
    rows::prepare_session(&mut db, &fields)?;
    transaction(&mut db, |db| {
        check()?;
        if clear {
            rows::check_replace(db, dst)?;
            db.command(&format!("DELETE FROM {table}"))?;
        }
        let mut batch = rows::Batch::new(&table, &names, &fields, batch_size);
        let mut index = 0;
        data.each(|row| {
            check()?;
            index += 1;
            let row = row.as_array().context("无效记录")?;
            ensure!(row.len() == names.len(), "第 {index} 行字段数量不符");
            let values = row
                .iter()
                .enumerate()
                .map(|(n, v)| {
                    rows::convert(v, source_kind, &source_types[n], d, fields[n], "")
                        .with_context(|| format!("目标表 {table} 第 {index} 行字段 {}", names[n]))
                })
                .collect::<Result<Vec<_>>>()?;
            batch.push(db, values)
        })?;
        check()?;
        batch.flush(db)?;
        check()
    })?;
    Ok(json!({"success":true,"writtenRows":count,"readRows":count,"nextOffset":count,"done":true}))
}
type Progress<'a> = &'a dyn Fn(usize, usize) -> Result<()>;
fn import(
    state: &Backend,
    db: &mut Db,
    cmd: &str,
    i: &Value,
    progress: Progress<'_>,
) -> Result<Value> {
    let meta = catalog::table(db, i)?;
    let preview = cmd != "transfer_execute_import";
    let path = if preview {
        let Some(p) = FileDialog::new()
            .add_filter("CSV / Excel", &["csv", "xlsx", "xls", "xlsb"])
            .pick_file()
        else {
            return Ok(files::cancel());
        };
        files::remember(state, &p)?;
        p
    } else {
        files::selected(state, i)?
    };
    let version = files::version(&path)?;
    ensure!(
        preview || i["fileVersion"] == version,
        "文件已变化，请重新预览"
    );
    let mut reader = import_reader(&path)?;
    let headers = reader.headers()?.clone();
    let mut seen = std::collections::HashSet::new();
    ensure!(
        !headers.is_empty()
            && headers
                .iter()
                .all(|v| !v.trim().is_empty() && seen.insert(v)),
        "列名为空或重复，请检查文件第一行"
    );
    let columns = array(&meta, "columns");
    if preview {
        let mut mapping = json!({});
        for header in &headers {
            if let Some(c) = columns
                .iter()
                .find(|c| text(c, "name").eq_ignore_ascii_case(header) && c["generated"] != true)
            {
                mapping[header] = c["name"].clone();
            }
        }
        let mut rows = vec![];
        for record in reader.records().take(51) {
            let row = record?;
            rows.push(Value::Object(
                headers
                    .iter()
                    .zip(row.iter())
                    .map(|(k, v)| (k.to_owned(), json!(v)))
                    .collect(),
            ));
        }
        let more = rows.len() > 50;
        rows.truncate(50);
        let mut data = i.clone();
        data.as_object_mut().context("导入参数无效")?.extend(json!({"success":true,"filePath":path,
          "fileName":path.file_name().unwrap_or_default().to_string_lossy(),"fileSize":path.metadata()?.len(),"fileVersion":version,"previewLimited":more,
          "fileHeaders":headers.iter().collect::<Vec<_>>(),"initialMapping":mapping,"tableColumns":columns,"previewRows":rows,"totalRows":rows.len()})
          .as_object().unwrap().clone());
        return Ok(data);
    }
    let mut cols = vec![];
    let mut indices = vec![];
    for (k, h) in headers.iter().enumerate() {
        let target = text(&i["columnMapping"], h);
        if target.is_empty() {
            continue;
        }
        ensure!(
            columns
                .iter()
                .any(|c| c["name"] == target && c["generated"] != true)
                && !cols.iter().any(|v| v == target),
            "目标列无效或重复"
        );
        cols.push(target.to_owned());
        indices.push(k);
    }
    ensure!(!cols.is_empty(), "请映射字段");
    let d = db.kind();
    ensure!(
        d != My || text(&meta, "engine").eq_ignore_ascii_case("innodb"),
        "导入需要支持事务的目标表"
    );
    let table = d.table(i)?;
    transaction(db, |db| {
        progress(0, 0)?;
        if i["clearTarget"] == true {
            db.command(&format!("DELETE FROM {table}"))?;
        }
        let mut n = 0;
        for record in reader.records() {
            progress(n, 0)?;
            let r = record?;
            let values = indices.iter().map(|&k| json!(r.get(k))).collect::<Vec<_>>();
            let sql = insert(d, &table, &cols, &values)?;
            db.command(&sql)
                .with_context(|| format!("导入第 {} 条失败", n + 1))?;
            n += 1;
        }
        ensure!(
            n > 0 || i["clearTarget"] != true,
            "文件没有记录，已取消清空"
        );
        ensure!(
            files::version(&path)? == version,
            "文件在导入中已变化，已回滚"
        );
        progress(n, n)?;
        Ok(json!({"success":true,"message":format!("已导入 {n} 条记录")}))
    })
}

fn dump(
    state: &Backend,
    db: &mut Db,
    i: &Value,
    events: Option<Channel<Value>>,
    mut writer: impl Write,
    preview: bool,
    progress: Progress<'_>,
) -> Result<usize> {
    let names = if text(i, "tableName").is_empty() {
        catalog::fields(db, i, false)?
            .into_iter()
            .filter(|((s, _), t)| {
                t["isView"] != true
                    && (text(i, "schemaName").is_empty() || s == text(i, "schemaName"))
            })
            .map(|(_, t)| t)
            .collect()
    } else {
        vec![catalog::table(db, i)?]
    };
    let names: Vec<Value> = if let Some(selected) = i.get("tableNames") {
        ensure!(
            db.kind() != Pg || !text(i, "schemaName").is_empty(),
            "批量导出前请指定模式"
        );
        let requested = selected.as_array().context("请选择数据表")?;
        ensure!(!requested.is_empty(), "请选择数据表");
        let mut available: HashMap<String, Value> = names
            .into_iter()
            .map(|t| (text(&t, "name").to_owned(), t))
            .collect();
        requested
            .iter()
            .map(|v| {
                available
                    .remove(v.as_str().context("无效的表名")?)
                    .context("选中的表已变化，请刷新")
            })
            .collect::<Result<_>>()?
    } else {
        names
    };
    let d = db.kind();
    for (k, table) in names.iter().enumerate() {
        if !preview
            && d == My
            && (i["includeData"] == true || matches!(text(i, "format"), "data" | "full"))
        {
            ensure!(
                text(table, "engine").eq_ignore_ascii_case("innodb"),
                "表 {} 不支持 InnoDB 一致性快照，请单独导出",
                text(table, "name")
            );
        }
        progress(k, names.len())?;
        let mut input = i.clone();
        input["tableName"] = table["name"].clone();
        input["schemaName"] = table["schemaName"].clone();
        let q = d.table(&input)?;
        if let Some(event) = &events {
            let _ = event.send(json!({"tableIndex":k+1,"tableTotal":names.len(),"current":k,"total":names.len(),"unit":"tables","message":format!("正在导出 {q}")}));
        }
        if i["format"] != "data" {
            let details = designer::dispatch(state, db, "designer_get_design", &input)?;
            let sql = required(&details, "source")?;
            writeln!(writer, "{};", sql.trim_end_matches(';'))?;
            if d == Lite {
                let t = d.lit(&table["name"])?;
                for row in db.exec(&format!("SELECT sql FROM sqlite_schema WHERE tbl_name={t} AND type='index' AND sql IS NOT NULL"),10000)?.rows{
                    writeln!(writer,"{};",row[0].as_str().context("索引无定义")?)?;
                }
            }
        }
        if i["includeData"] == true || matches!(text(i, "format"), "data" | "full") {
            let cols = array(table, "columns")
                .iter()
                .filter(|f| f["generated"] != true)
                .map(|c| d.ident(text(c, "name")))
                .collect::<Vec<_>>();
            let keys = array(table, "columns")
                .iter()
                .filter(|f| f["primary"] == true)
                .map(|c| d.ident(text(c, "name")))
                .collect::<Vec<_>>();
            let order = if keys.is_empty() {
                String::new()
            } else {
                format!(" ORDER BY {}", keys.join(","))
            };
            let limit = if preview {
                i["maxRowsPerTable"].as_u64().unwrap_or(50).clamp(1, 500) as usize
            } else {
                1000
            };
            let sql = format!("SELECT {} FROM {q}{order}", cols.join(","));
            let data = if preview {
                db.exec(&format!("{sql} LIMIT {limit}"), limit)?
            } else {
                db.stream(&sql, limit)?
            };
            let names = data.names.clone();
            let total = data.rows.len() + data.extra;
            let mut n = 0;
            data.each(|row| {
                n += 1;
                progress(n, total)?;
                writeln!(
                    writer,
                    "{};",
                    insert(d, &q, &names, row.as_array().context("数据无效")?)?
                )?;
                Ok(())
            })?;
        }
        if let Some(event) = &events {
            let _ = event
                .send(json!({"current":k+1,"total":names.len(),"unit":"tables","message":format!("已导出 {q}")}));
        }
    }
    Ok(names.len())
}

fn export(
    progress: Progress<'_>,
    state: &Backend,
    db: &mut Db,
    cmd: &str,
    i: &Value,
    events: Option<Channel<Value>>,
) -> Result<Value> {
    if cmd == "databases_export_sql" {
        let Some(path) = FileDialog::new().set_file_name("export.sql").save_file() else {
            return Ok(files::cancel());
        };
        let mut file = tempfile::NamedTempFile::new_in(path.parent().context("无效目录")?)?;
        db.command(match db.kind() {
            My => "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
            Pg => "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
            Lite => "BEGIN",
        })?;
        if db.kind() == My {
            db.command("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")?;
        }
        let dumped = dump(state, db, i, events, &mut file, false, progress);
        db.command("ROLLBACK").context("结束备份快照失败")?;
        dumped?;
        progress(1, 1)?;
        file.as_file().sync_all()?;
        file.persist(&path)?;
        files::remember(state, &path)?;
        return Ok(json!({"success":true,"filePath":path,"message":"导出完成"}));
    }
    let format = text(i, "format");
    if cmd == "databases_preview_export_sql" || matches!(format, "full" | "schema" | "data") {
        let mut buf = vec![];
        let count = dump(
            state,
            db,
            i,
            events,
            &mut buf,
            cmd == "databases_preview_export_sql",
            progress,
        )?;
        let sql = String::from_utf8(buf)?;
        return Ok(
            json!({"success":true,"tableCount":count,"sqlPreview":sql,"content":sql,"extension":"sql"}),
        );
    }
    let d = db.kind();
    let table = d.table(i)?;
    let cols = array(i, "selectedColumns")
        .iter()
        .filter_map(Value::as_str)
        .map(|s| d.ident(s))
        .collect::<Vec<_>>();
    let cols = if cols.is_empty() {
        "*".into()
    } else {
        cols.join(",")
    };
    let data = db.stream(&format!("SELECT {cols} FROM {table}"), 500)?;
    save_rows_with(state, data, i, progress)
}

pub fn save_rows(state: &Backend, data: engine::Data, i: &Value) -> Result<Value> {
    save_rows_with(state, data, i, &|_, _| Ok(()))
}
fn save_rows_with(
    state: &Backend,
    data: engine::Data,
    i: &Value,
    progress: Progress<'_>,
) -> Result<Value> {
    let total = data.rows.len() + data.extra;
    let mut count = 0;
    progress(0, total)?;
    let format = text(i, "format");
    let name = required(i, "tableName")?;
    if matches!(format, "xlsx" | "excel") {
        let bytes = excel(data, i["includeHeader"] != false, progress)?;
        progress(total, total)?;
        return files::save(state, &format!("{name}.xlsx"), &bytes, None);
    }
    ensure!(
        matches!(format, "csv" | "json" | "markdown"),
        "请选择 CSV、JSON、Excel 或 Markdown"
    );
    let ext = if format == "markdown" { "md" } else { format };
    let default = Path::new(name)
        .file_name()
        .context("无效表名")?
        .to_string_lossy();
    let Some(path) = files::dialog(state, "downloadDir")
        .set_file_name(format!("{default}.{ext}"))
        .save_file()
    else {
        return Ok(files::cancel());
    };
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("目录不存在")?)?;
    let names = data.names.clone();
    let mut out = std::io::BufWriter::new(file.as_file_mut());
    match format {
        "csv" => {
            let mut writer = csv::Writer::from_writer(&mut out);
            if i["includeHeader"] != false {
                writer.write_record(&names)?;
            }
            data.each(|row| {
                count += 1;
                progress(count, total)?;
                writer.write_record(row.as_array().context("无效记录")?.iter().map(
                    |c| match c {
                        Value::Null => String::new(),
                        Value::String(v) => v.clone(),
                        _ => c.to_string(),
                    },
                ))?;
                Ok(())
            })?;
            writer.flush()?;
        }
        "json" => {
            out.write_all(b"[")?;
            let mut first = true;
            data.each(|row| {
                count += 1;
                progress(count, total)?;
                if !first {
                    out.write_all(b",")?;
                }
                first = false;
                let v = Value::Object(
                    names
                        .iter()
                        .cloned()
                        .zip(row.as_array().context("无效记录")?.iter().cloned())
                        .collect(),
                );
                serde_json::to_writer(&mut out, &v)?;
                Ok(())
            })?;
            out.write_all(b"]")?;
        }
        _ => {
            let escape = |v: &str| v.replace('|', "\\|").replace('\n', "<br>");
            writeln!(
                out,
                "| {} |\n|{}",
                names
                    .iter()
                    .map(|s| escape(s))
                    .collect::<Vec<_>>()
                    .join(" | "),
                "---|".repeat(names.len())
            )?;
            data.each(|row| {
                count += 1;
                progress(count, total)?;
                let fields = row
                    .as_array()
                    .context("无效记录")?
                    .iter()
                    .map(|v| v.as_str().map(escape).unwrap_or_else(|| v.to_string()))
                    .collect::<Vec<_>>();
                writeln!(out, "| {} |", fields.join(" | "))?;
                Ok(())
            })?;
        }
    }
    out.flush()?;
    drop(out);
    progress(total, total)?;
    file.as_file().sync_all()?;
    file.persist(&path)?;
    files::remember(state, &path)?;
    Ok(json!({"success":true,"filePath":path,"message":"数据已导出"}))
}

fn script_stamp(stamp: &str, digest: &[u8]) -> String {
    format!(
        "{stamp}-{}",
        digest
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}
fn script(
    state: &Backend,
    db: &mut Db,
    cmd: &str,
    i: &Value,
    progress: Progress<'_>,
) -> Result<Value> {
    if cmd == "connections_execute_sql_file" {
        let path = files::selected(state, i)?;
        ensure!(
            path.extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("sql")),
            "请选择 SQL 文件"
        );
        let stamp = files::version(&path)?;

        let sql = fs::read_to_string(&path)?;
        ensure!(
            stamp == files::version(&path)?
                && i["fileVersion"] == script_stamp(&stamp, &openssl::sha::sha256(sql.as_bytes())),
            "脚本已变化，请重新预览"
        );
        if db.kind() == Pg && !text(i, "schemaName").is_empty() {
            db.command(&format!(
                "SET search_path TO {}",
                Pg.ident(required(i, "schemaName")?)
            ))?;
        }
        return run_script(
            db,
            &sql,
            i["continueOnError"] == true,
            i["inTransaction"] == true,
            progress,
        );
    }
    let Some(path) = FileDialog::new().add_filter("SQL", &["sql"]).pick_file() else {
        return Ok(files::cancel());
    };
    use std::io::Read;
    let stamp = files::version(&path)?;
    let mut file = fs::File::open(&path)?;
    let mut sample = Vec::new();
    let mut buf = [0; 65536];
    let mut hash = openssl::sha::Sha256::new();
    let (mut size, mut lines, mut last) = (0usize, 0usize, b'\n');
    const CAP: usize = 4 * 1024 * 1024;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        lines += buf[..n].iter().filter(|c| **c == b'\n').count();
        last = buf[n - 1];
        size += n;
        sample.extend_from_slice(&buf[..n.min(CAP - sample.len())]);
    }
    ensure!(
        stamp == files::version(&path)?,
        "预览期间脚本已变化，请重新选择"
    );
    let sql = match std::str::from_utf8(&sample) {
        Ok(s) => s,
        Err(e) if e.error_len().is_none() && size > CAP => {
            std::str::from_utf8(&sample[..e.valid_up_to()])?
        }
        Err(_) => bail!("请选择 UTF-8 编码的 SQL 文件"),
    };
    let parts = if size <= CAP {
        Some(statements(sql, db.kind())?)
    } else {
        None
    };
    let automatic = db.kind() != My
        || parts.as_ref().is_some_and(|v| {
            v.iter().all(|(_, kind)| {
                matches!(
                    kind.as_str(),
                    "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "REPLACE"
                )
            })
        });
    files::remember(state, &path)?;
    let mut data = i.clone();
    data["filePath"] = json!(path);
    data["fileName"] = json!(path.file_name().unwrap_or_default().to_string_lossy());
    data["fileSize"] = json!(size);
    data["totalLines"] = json!(lines + usize::from(last != b'\n'));
    data["statementCount"] = json!(parts.as_ref().map(Vec::len));
    data["automaticTransaction"] = json!(automatic);
    data["fileVersion"] = json!(script_stamp(&stamp, &hash.finish()));
    data["sqlPreview"] = json!(sql.chars().take(50000).collect::<String>());
    data["isTruncated"] = json!(sql.chars().count() > 50000);
    data["success"] = json!(true);
    Ok(data)
}

pub fn dispatch(
    state: &Backend,
    db: &mut Db,
    cmd: &str,
    i: &Value,
    events: Option<Channel<Value>>,
) -> Result<Value> {
    with_progress(state, db, cmd, i, events, &|_, _| Ok(()))
}
pub(crate) fn with_progress(
    state: &Backend,
    db: &mut Db,
    cmd: &str,
    i: &Value,
    events: Option<Channel<Value>>,
    progress: Progress<'_>,
) -> Result<Value> {
    match cmd {
        "transfer_preview_import" | "transfer_execute_import" | "sidebar_import_data" => {
            import(state, db, cmd, i, progress)
        }
        "databases_export_sql"
        | "databases_preview_export_sql"
        | "sidebar_export_data"
        | "transfer_export_custom_data" => export(progress, state, db, cmd, i, events),
        "connections_preview_sql_file"
        | "connections_execute_sql_file"
        | "sidebar_run_sql_file" => script(state, db, cmd, i, progress),
        "tables_update_row" | "tables_update_rows" | "tables_delete_row" | "queries_update_row" => {
            write_rows(db, cmd, i)
        }
        _ => bail!("当前驱动还未实现此操作"),
    }
}
fn write_rows(db: &mut Db, cmd: &str, i: &Value) -> Result<Value> {
    let table = catalog::table(db, i)?;
    let d = db.kind();
    let name = d.table(i)?;
    let fields = array(&table, "columns");
    let rows = if cmd == "tables_update_rows" {
        array(i, "rows")
    } else {
        std::slice::from_ref(i)
    };
    transaction(db, |db| {
        for r in rows {
            let mut keys = vec![];
            for f in fields.iter().filter(|f| f["primary"] == true) {
                let col = required(f, "name")?;
                let v = &r["primaryKeyValues"][col];
                ensure!(!v.is_null(), "缺少主键值");
                keys.push(format!("{}={}", d.ident(col), d.lit(v)?));
            }
            ensure!(!keys.is_empty(), "表缺少主键");
            let sql = if cmd == "tables_delete_row" {
                format!("DELETE FROM {name}")
            } else {
                let mut terms = vec![];
                for (k, v) in r["changes"].as_object().context("缺少变更")? {
                    ensure!(
                        fields.iter().any(|f| text(f, "name") == k
                            && f["primary"] != true
                            && f["generated"] != true),
                        "字段不可修改"
                    );
                    terms.push(format!("{}={}", d.ident(k), d.lit(v)?));
                }
                format!("UPDATE {name} SET {}", terms.join(","))
            };
            ensure!(
                db.exec(&format!("{sql} WHERE {}", keys.join(" AND ")), 0)?
                    .affected
                    == 1,
                "记录已发生变化，请刷新后重试"
            );
        }
        Ok(ok())
    })
}

fn import_reader(path: &std::path::Path) -> Result<csv::Reader<std::fs::File>> {
    use calamine::{DataType, Reader};
    use std::io::Seek;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "csv" {
        return Ok(csv::Reader::from_path(path)?);
    }
    ensure!(
        matches!(ext.as_str(), "xls" | "xlsx" | "xlsb"),
        "请选择 CSV 或 Excel 文件"
    );
    let mut excel = calamine::open_workbook_auto(path)?;
    let sheet = excel.worksheet_range_at(0).context("没有工作表")??;
    let mut writer = csv::Writer::from_writer(tempfile::tempfile()?);
    for row in sheet.rows() {
        ensure!(
            !row.iter().any(|v| v.is_error()),
            "工作表含错误单元格，请修正后再导入"
        );
        writer.write_record(row.iter().map(|v| {
            v.as_datetime()
                .filter(|_| v.is_datetime())
                .map(|dt| dt.to_string())
                .unwrap_or_else(|| v.to_string())
        }))?;
    }
    let mut f = writer.into_inner()?;
    f.rewind()?;
    Ok(csv::Reader::from_reader(f))
}
fn excel(data: engine::Data, header: bool, progress: Progress<'_>) -> Result<Vec<u8>> {
    let mut book = rust_xlsxwriter::Workbook::new();
    let sheet = book.add_worksheet();
    if header {
        for (j, n) in data.names.iter().enumerate() {
            sheet.write_string(0, j.try_into()?, n)?;
        }
        sheet.set_freeze_panes(1, 0)?;
    }
    let total = data.rows.len() + data.extra;
    let mut i = u32::from(header);
    data.each(|row| {
        progress(i as usize - usize::from(header), total)?;
        for (j, v) in row.as_array().context("无效记录")?.iter().enumerate() {
            let col = j.try_into()?;
            match v {
                Value::Null => {}
                Value::Bool(b) => {
                    sheet.write_boolean(i, col, *b)?;
                }
                Value::Number(n) if n.to_string().len() <= 15 => {
                    sheet.write_number(i, col, n.as_f64().context("数值错误")?)?;
                }
                Value::String(s) => {
                    sheet.write_string(i, col, s)?;
                }
                _ => {
                    sheet.write_string(i, col, v.to_string())?;
                }
            }
        }
        i += 1;
        Ok(())
    })?;
    Ok(book.save_to_buffer()?)
}

// 按数据库方言识别脚本边界，保留字符串、注释和存储程序内的分号。
pub(crate) fn statements(sql: &str, d: Dialect) -> Result<Vec<(&str, String)>> {
    let sql = sql.trim_start_matches('\u{feff}');
    let mut out = vec![];
    let (mut start, mut n) = (0, 0);
    let mut delimiter = ";";
    let mut first = String::new();
    while n < sql.len() {
        let rest = &sql[n..];
        if rest.starts_with(delimiter) {
            let end = n + delimiter.len();
            if d == Lite && first == "CREATE" {
                let code = std::ffi::CString::new(&sql[start..end])?;
                // sqlite3_complete 仅在此调用期间读取以 NUL 结尾的 UTF-8 缓冲区。
                if unsafe { rusqlite::ffi::sqlite3_complete(code.as_ptr()) } == 0 {
                    n = end;
                    continue;
                }
            }
            if !first.is_empty() {
                out.push((sql[start..n].trim(), std::mem::take(&mut first)));
            }
            start = end;
            n = end;
            continue;
        }
        let c = rest.chars().next().unwrap();
        if rest.starts_with("--") || (d == My && c == '#') {
            n += rest.find('\n').unwrap_or(rest.len());
            continue;
        }
        if rest.starts_with("/*") {
            ensure!(
                !rest.starts_with("/*!"),
                "含 MySQL 可执行注释，请在编辑器中审核执行"
            );
            n += rest.find("*/").context("注释没有结束")? + 2;
            continue;
        }
        if c.is_whitespace() {
            n += c.len_utf8();
            continue;
        }
        if first.is_empty() {
            first = rest
                .chars()
                .take_while(char::is_ascii_alphabetic)
                .collect::<String>()
                .to_uppercase();
            if first == "DELIMITER" && d == My {
                let line = rest.lines().next().unwrap();
                delimiter = line[9..].trim();
                ensure!(!delimiter.is_empty(), "无效分隔符");
                first.clear();
                n += line.len();
                start = n;
                continue;
            }
            if first.is_empty() {
                first = "SQL".into();
            }
        }
        if c == '$' && d == Pg {
            let end = rest[1..].find('$').map(|v| v + 1);
            if let Some(k) =
                end.filter(|&k| rest[1..k].chars().all(|v| v.is_alphanumeric() || v == '_'))
            {
                let tag = &rest[..=k];
                n += tag.len() * 2 + rest[tag.len()..].find(tag).context("函数体未结束")?;
                continue;
            }
        }
        if matches!(c, '\'' | '"' | '\x60') || (d == Lite && c == '[') {
            let close = if c == '[' { ']' } else { c };
            let escape = d == My || (d == Pg && sql[..n].ends_with(['e', 'E']));
            n += 1;
            loop {
                let v = sql[n..].chars().next().context("引号未结束")?;
                n += v.len_utf8();
                if escape && v == '\\' {
                    n += sql[n..].chars().next().context("转义不完整")?.len_utf8();
                    continue;
                }
                if v == close {
                    if sql[n..].starts_with(close) {
                        n += 1;
                    } else {
                        break;
                    }
                }
            }
        } else {
            n += c.len_utf8();
        }
    }
    if !first.is_empty() {
        out.push((sql[start..].trim(), first));
    }
    Ok(out)
}
fn run_script(
    db: &mut Db,
    sql: &str,
    keep: bool,
    atomic: bool,
    progress: Progress<'_>,
) -> Result<Value> {
    let parts = statements(sql, db.kind())?;
    ensure!(!parts.is_empty(), "脚本无有效语句");
    if atomic || keep {
        ensure!(
            !parts.iter().any(|(_, k)| matches!(
                k.as_str(),
                "BEGIN" | "COMMIT" | "END" | "START" | "ROLLBACK" | "RELEASE" | "SAVEPOINT"
            )),
            "脚本已包含事务控制，请关闭自动事务及遇错继续"
        );
    }
    if atomic && db.kind() == My {
        ensure!(
            parts.iter().all(|(_, k)| matches!(
                k.as_str(),
                "SELECT" | "INSERT" | "DELETE" | "UPDATE" | "REPLACE"
            )),
            "MySQL 自动事务只允许查询和数据修改"
        );
    }
    let run = |db: &mut Db| -> Result<Value> {
        let mut failed = 0;
        let mut errors = vec![];
        for (n, (stmt, _)) in parts.iter().enumerate() {
            if let Err(e) = progress(n, parts.len()) {
                if atomic || n == 0 {
                    return Err(e);
                }
                return Ok(
                    json!({"success":false,"partial":true,"message":format!("{e}，前 {n} 条可能已提交，请核对结果")}),
                );
            }
            if keep && atomic {
                db.command("SAVEPOINT nexora_script")?;
            }
            if let Err(e) = db.exec(stmt, 1) {
                if !keep {
                    if !atomic && n > 0 {
                        return Ok(
                            json!({"success":false,"partial":true,"message":format!("第 {} 条失败，前 {n} 条可能已提交，请核对结果。{e}",n+1)}),
                        );
                    }
                    bail!("第 {} 条失败：{e}", n + 1);
                }
                if atomic {
                    db.command("ROLLBACK TO SAVEPOINT nexora_script")?;
                }
                failed += 1;
                if errors.len() < 10 {
                    errors.push(format!("第 {} 条：{e}", n + 1));
                }
            }
            if keep && atomic {
                db.command("RELEASE SAVEPOINT nexora_script")?;
            }
        }
        if atomic {
            progress(parts.len(), parts.len())?;
        }
        if failed > 0 {
            let msg = format!(
                "共 {} 条，失败 {failed} 条。{}",
                parts.len(),
                errors.join("\n")
            );
            if atomic {
                bail!("本次事务已回滚。{msg}");
            }
            return Ok(
                json!({"success":false,"partial":true,"message":format!("其他成功语句可能已提交，请勿直接重试。{msg}")}),
            );
        }
        Ok(json!({"success":true,"message":format!("已执行 {} 条语句",parts.len())}))
    };
    if atomic {
        transaction(db, run)
    } else {
        run(db)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn memory() -> Db {
        Db::Lite(Connection::open_in_memory().unwrap())
    }
    #[test]
    fn dump_only_selected_tables() -> Result<()> {
        let state = Backend::new(Connection::open_in_memory()?);
        let mut db = memory();
        db.command("CREATE TABLE chosen(id INTEGER)")?;
        db.command("INSERT INTO chosen VALUES (42)")?;
        db.command("CREATE TABLE excluded(id INTEGER)")?;
        let mut buf = vec![];
        let mut input = json!({"tableNames":["chosen"], "includeData":true});
        assert_eq!(
            dump(&state, &mut db, &input, None, &mut buf, false, &|_, _| Ok(
                ()
            ))?,
            1
        );
        let sql = String::from_utf8(buf)?;
        assert!(sql.contains("chosen") && sql.contains("42") && !sql.contains("excluded"));
        for invalid in [json!([]), json!(["missing"])] {
            input["tableNames"] = invalid;
            assert!(dump(&state, &mut db, &input, None, vec![], false, &|_, _| Ok(())).is_err());
        }
        Ok(())
    }
    #[test]
    fn file_alias_is_rejected_before_delete() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = dir.path().join("db.sqlite");
        let db = Connection::open(&file)?;
        db.execute_batch("CREATE TABLE log(id INTEGER);INSERT INTO log VALUES (1),(2)")?;
        let a = Arc::new(Mutex::new(Db::Lite(db)));
        let b = Arc::new(Mutex::new(Db::Lite(Connection::open(file)?)));
        let result = copy_table(
            &a,
            &b,
            &json!({"tableName":"log"}),
            &json!({"tableName":"LOG"}),
            true,
            500,
            &false.into(),
        );
        assert!(result.unwrap_err().to_string().contains("相同"));
        assert_eq!(lock(&a)?.exec("SELECT COUNT(*) FROM log", 1)?.count()?, 2);
        Ok(())
    }
    #[test]
    fn late_error_rolls_back_whole_table() -> Result<()> {
        let db = Arc::new(Mutex::new(memory()));
        {
            let mut d = lock(&db)?;
            d.command("CREATE TABLE a(id INTEGER)")?;
            d.command("WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<600) INSERT INTO a SELECT n FROM t")?;
            d.command("CREATE TABLE b(id INTEGER CHECK(id<550))")?;
            d.command("INSERT INTO b VALUES (0)")?;
        }
        let copy = || {
            copy_table(
                &db,
                &db,
                &json!({"tableName":"a"}),
                &json!({"tableName":"b"}),
                true,
                500,
                &false.into(),
            )
        };
        assert!(copy().is_err());
        assert_eq!(
            lock(&db)?.exec("SELECT id FROM b", 5)?.rows,
            vec![json!([0])]
        );
        lock(&db)?.command("DELETE FROM a WHERE id>=550")?;
        assert_eq!(copy()?["writtenRows"], 549);
        Ok(())
    }
    #[test]
    fn script_recovery_and_atomicity() -> Result<()> {
        let mut d = memory();
        d.command("CREATE TABLE t(x TEXT UNIQUE)")?;
        let script = "INSERT INTO t VALUES ('a;b'); -- ;\nINSERT INTO t VALUES ('a;b'); INSERT INTO t VALUES ('ok');";
        assert!(run_script(&mut d, script, true, true, &|_, _| Ok(())).is_err());
        assert_eq!(d.exec("SELECT COUNT(*) FROM t", 1)?.count()?, 0);
        assert_eq!(
            run_script(&mut d, script, true, false, &|_, _| Ok(()))?["partial"],
            true
        );
        assert_eq!(d.exec("SELECT COUNT(*) FROM t", 1)?.count()?, 2);
        Ok(())
    }
    #[test]
    fn backup_restore_binary_and_cancel() -> Result<()> {
        let state = Backend::new(Connection::open_in_memory()?);
        let mut src = memory();
        src.command("CREATE TABLE t(id INTEGER PRIMARY KEY,name TEXT,b BLOB)")?;
        src.command("CREATE INDEX ix_t ON t(name)")?;
        src.command("WITH RECURSIVE seq(id) AS(SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id<1501) INSERT INTO t SELECT id,'a;''b-'||id,X'0001fe' FROM seq")?;
        let mut buf = vec![];
        let input = json!({"databaseName":"main","format":"full"});
        assert_eq!(
            dump(&state, &mut src, &input, None, &mut buf, false, &|_, _| Ok(
                ()
            ))?,
            1
        );
        let backup = String::from_utf8(buf)?;
        let mut db = memory();
        let cancel = |n: usize, _total: usize| {
            ensure!(n < 100, "任务已取消");
            Ok(())
        };
        let e = run_script(&mut db, &backup, false, true, &cancel).unwrap_err();
        assert!(e.to_string().contains("任务已取消"));
        assert_eq!(
            db.exec("SELECT count(*) FROM sqlite_schema WHERE type='table'", 1)?
                .count()?,
            0
        );
        run_script(&mut db, &backup, false, true, &|_, _| Ok(()))?;
        assert_eq!(db.exec("SELECT count(*) FROM t", 1)?.count()?, 1501);
        assert_eq!(
            db.exec("SELECT name,hex(b) FROM t WHERE id=1501", 1)?.rows[0],
            json!(["a;'b-1501", "0001FE"])
        );
        assert_eq!(
            db.exec(
                "SELECT count(*) FROM pragma_index_list('t') WHERE name='ix_t'",
                1
            )?
            .count()?,
            1
        );
        Ok(())
    }
    #[test]
    fn excel_round_trip() -> Result<()> {
        let mut d = memory();
        let data = d.stream("SELECT '=1+1' AS content, '00123' AS id", 1)?;
        let file = tempfile::Builder::new().suffix(".xlsx").tempfile()?;
        fs::write(file.path(), excel(data, true, &|_, _| Ok(()))?)?;
        let mut reader = import_reader(file.path())?;
        assert_eq!(
            reader.records().next().unwrap()?.iter().collect::<Vec<_>>(),
            vec!["=1+1", "00123"]
        );
        Ok(())
    }
}
