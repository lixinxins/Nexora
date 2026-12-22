use crate::*;
use engine::{
    Db,
    Dialect::{self, *},
};
use mysql::prelude::Queryable;
use std::{collections::BTreeMap, time::Instant};

pub struct Page {
    pub conn: i64,
    input: Value,
    table: Value,
    rows: Vec<Value>,
    pending: Mutex<Option<PendingText>>,
}

// One save per page. Staging never touches the database or holds a connection.
#[derive(Default)]
struct PendingText {
    id: String,
    values: BTreeMap<u64, (String, usize)>,
}

fn stage_text(p: &Page, input: &Value) -> Result<Value> {
    let id = required(input, "upload")?;
    let mut pending = lock(&p.pending)?;
    if input["discard"] == true {
        if pending.as_ref().is_some_and(|v| v.id == id) {
            *pending = None;
        }
        return Ok(ok());
    }
    let key = input["key"].as_u64().context("缺少文本编号")?;
    let offset = input["offset"].as_u64().context("缺少文本位置")? as usize;
    let chunk = input["chunk"].as_str().context("缺少文本内容")?;
    if key == 0 && offset == 0 {
        *pending = Some(PendingText {
            id: id.to_owned(),
            ..Default::default()
        });
    }
    let upload = pending
        .as_mut()
        .filter(|v| v.id == id)
        .context("文本传输已过期")?;
    let (value, units) = upload.values.entry(key).or_default();
    ensure!(*units == offset, "文本分块顺序错误");
    value.push_str(chunk);
    *units += chunk.encode_utf16().count();
    Ok(ok())
}

fn take_text(p: &Page, input: &Value) -> Result<Value> {
    let id = required(input, "upload")?;
    let mut pending = lock(&p.pending)?;
    ensure!(
        pending.as_ref().is_some_and(|v| v.id == id),
        "文本传输已过期"
    );
    let mut upload = pending.take().unwrap();
    drop(pending);
    let mut result = input.clone();
    for edit in result["edits"].as_array_mut().context("缺少修改记录")? {
        if let Some(changes) = edit["changes"].as_object_mut() {
            for v in changes.values_mut() {
                if let Some(key) = v["stagedText"].as_u64() {
                    let (text, units) = upload.values.remove(&key).context("缺少文本分块")?;
                    ensure!(v["length"].as_u64() == Some(units as u64), "文本传输不完整");
                    *v = Value::String(text);
                }
            }
        }
    }
    ensure!(upload.values.is_empty(), "文本编号不匹配");
    Ok(result)
}

pub(crate) fn predicate(i: &Value, fields: &[Value], d: Dialect) -> Result<(String, String)> {
    let find = |col: &str, arg: &str, lower: bool| {
        let cast = if d == My { "CHAR" } else { "TEXT" };
        let source = format!("CAST({col} AS {cast})");
        let (x, y) = if lower {
            (format!("LOWER({source})"), format!("LOWER({arg})"))
        } else {
            (source, arg.into())
        };
        format!("{}({x},{y})", if d == Pg { "strpos" } else { "instr" })
    };
    build_predicate(i, fields, |name| d.ident(name), |value| d.lit(value), find)
}

// 字段白名单、逻辑分组和排序由所有关系型驱动共享，引用和字符串比较交给各方言。
pub fn build_predicate(
    i: &Value,
    fields: &[Value],
    ident: impl Fn(&str) -> String,
    literal: impl Fn(&Value) -> Result<String>,
    find: impl Fn(&str, &str, bool) -> String,
) -> Result<(String, String)> {
    let column = |name: &str| -> Result<String> {
        ensure!(
            fields.iter().any(|f| f["name"] == name),
            "筛选或排序字段不存在"
        );
        Ok(ident(name))
    };
    let mut clauses = Vec::new();
    let filter = &i["filter"];
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in array(filter, "filters") {
        let col = column(text(f, "column"))?;
        let arg = literal(&f["value"])?;
        let term = match text(f, "operator") {
            "isNull" => format!("{col} IS NULL"),
            "isNotNull" => format!("{col} IS NOT NULL"),
            "isEmpty" => format!("{col}=''"),
            "isNotEmpty" => format!("{col}<>''"),
            "isEmptyOrNull" => format!("({col} IS NULL OR {col}='')"),
            "contains" => format!("{}>0", find(&col, &arg, false)),
            "startsWith" => format!("{}=1", find(&col, &arg, false)),
            op => {
                let cmp = match op {
                    "equals" => "=",
                    "notEquals" => "<>",
                    "greaterThan" => ">",
                    "lessThan" => "<",
                    "greaterThanOrEqual" => ">=",
                    "lessThanOrEqual" => "<=",
                    _ => bail!("无效筛选操作"),
                };
                format!("{col} {cmp} {arg}")
            }
        };
        groups
            .entry(f["group"].as_i64().unwrap_or(1).to_string())
            .or_default()
            .push(term);
    }
    let join = |k: &str| if filter[k] == "OR" { " OR " } else { " AND " };
    if !groups.is_empty() {
        let parts: Vec<_> = groups
            .into_values()
            .map(|g| format!("({})", g.join(join("logic"))))
            .collect();
        clauses.push(format!("({})", parts.join(join("groupLogic"))));
    }
    let search = &i["search"];
    if !text(search, "value").is_empty() {
        let arg = literal(&search["value"])?;
        let mut terms = vec![];
        for f in fields {
            if !text(search, "column").is_empty() && f["name"] != search["column"] {
                continue;
            }
            terms.push(format!("{}>0", find(&column(text(f, "name"))?, &arg, true)));
        }
        ensure!(!terms.is_empty(), "搜索字段不存在");
        clauses.push(format!("({})", terms.join(" OR ")));
    }
    let mut sort = vec![];
    for f in array(i, "sort") {
        sort.push(format!(
            "{} {}",
            column(text(f, "name"))?,
            if f["dir"] == -1 { "DESC" } else { "ASC" }
        ));
    }
    for f in fields {
        if f["primary"] == true && !array(i, "sort").iter().any(|o| o["name"] == f["name"]) {
            sort.push(column(text(f, "name"))?);
        }
    }
    Ok((
        if clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", clauses.join(" AND "))
        },
        if sort.is_empty() {
            String::new()
        } else {
            format!(" ORDER BY {}", sort.join(", "))
        },
    ))
}

pub fn browse(state: &Backend, db: &mut Db, cmd: &str, i: &Value) -> Result<Value> {
    let start = Instant::now();
    let table = catalog::table(db, i)?;
    let fields = array(&table, "columns");
    let d = db.kind();
    let name = d.table(i)?;
    let (filter, mut order) = predicate(i, fields, d)?;
    if !fields.iter().any(|f| f["primary"] == true) && cmd == "tables_read_data" {
        for f in fields {
            let key = text(f, "name");
            if !array(i, "sort").iter().any(|o| o["name"] == key) {
                let col = d.ident(key);
                order.push_str(if order.is_empty() { " ORDER BY " } else { ", " });
                order.push_str(&match d {
                    Pg => format!("({col})::text COLLATE \"C\""),
                    My => format!("BINARY {col}"),
                    Lite => format!("{col} COLLATE BINARY"),
                });
            }
        }
    }
    let from = format!(" FROM {name}{filter}");
    let count = format!("SELECT COUNT(*){from}");
    if cmd == "tables_count_page" {
        return Ok(json!({"success":true,"total":db.exec(&count,1)?.count()?}));
    }
    let limit = i["limit"].as_u64().unwrap_or(100).clamp(
        1,
        if cmd == "tables_read_data" {
            50000
        } else {
            5000
        },
    ) as usize;
    let offset = i["offset"].as_u64().unwrap_or(0);
    let cols = fields
        .iter()
        .map(|f| d.ident(text(f, "name")))
        .collect::<Vec<_>>()
        .join(",");
    let base = format!("SELECT {cols}{from}{order}");
    let sql = format!("{base} LIMIT {limit} OFFSET {offset}");
    let mut data = db.exec(
        &format!("{base} LIMIT {} OFFSET {offset}", limit + 1),
        limit + 1,
    )?;
    let more = data.rows.len() > limit;
    data.rows.truncate(limit);
    ensure!(data.names.len() == fields.len(), "表结构已变化，请刷新");
    let total = if !more && (offset == 0 || !data.rows.is_empty()) {
        Some(offset as i64 + data.rows.len() as i64)
    } else if i["count"] == true || cmd == "tables_read_data" {
        Some(db.exec(&count, 1)?.count()?)
    } else {
        None
    };
    if cmd == "tables_read_data" {
        return Ok(
            json!({"success":true,"columns":data.names,"rows":data.objects(),"totalRows":total,"hasNext":more}),
        );
    }
    cache_page(state, i, table, data, total, more, sql, start)
}
// Keep original values in Page for exports, conflict checks and edits.
fn display_rows(rows: &[Value], compact: bool) -> Value {
    if !compact {
        return Value::Array(rows.to_vec());
    }
    Value::Array(rows.iter().map(|row| {
        Value::Array(row.as_array().unwrap().iter().map(|v| match v.as_str() {
            Some(s) if s.len() > 4096 => json!({
                "deferred":"text", "bytes":s.len(), "preview":s.chars().take(120).collect::<String>()
            }),
            _ => v.clone(),
        }).collect())
    }).collect())
}

fn text_chunk(text: &str, offset: usize) -> Result<Value> {
    ensure!(text.is_char_boundary(offset), "无效的文本位置");
    let mut end = (offset + 128 * 1024).min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(json!({"success":true,"chunk":&text[offset..end],"end":end,"total":text.len()}))
}

pub fn cache_page(
    state: &Backend,
    i: &Value,
    table: Value,
    data: engine::Data,
    total: Option<i64>,
    more: bool,
    sql: String,
    start: Instant,
) -> Result<Value> {
    let fields = array(&table, "columns");
    let token = uuid::Uuid::new_v4().to_string();
    let mut response = json!({"success":true,"token":token,"fields":fields,"view":table["isView"],"total":total,
        "hasNext":more,"sql":sql,"nextKey":null,"durationMs":start.elapsed().as_millis()});
    response["rows"] = display_rows(&data.rows, i["compactText"] == true);
    let mut pages = lock(&state.pages)?;
    ensure!(
        pages.len() < 256,
        "打开的数据页过多，请关闭不使用的标签后重试"
    );
    pages.insert(
        token,
        Arc::new(Page {
            pending: Mutex::default(),
            conn: id(i)?,
            input: i.clone(),
            table,
            rows: data.rows,
        }),
    );
    Ok(response)
}

struct Statement {
    index: i64,
    sql: String,
    predicate: String,
    params: Vec<mysql::Value>,
}

fn commands(page: &Page, i: &Value, d: Dialect) -> Result<Vec<Statement>> {
    let fields = array(&page.table, "columns");
    let name = d.table(&page.input)?;
    ensure!(page.table["isView"] != true, "视图只读");
    let mut sql = vec![];
    for edit in array(i, "edits") {
        let index = edit["index"].as_i64().context("行标识无效")?;
        let add = index < 0;
        let mut cols = vec![];
        let mut values = vec![];
        let mut where_sql = String::new();
        let mut params = vec![];
        if !add {
            let old = page.rows.get(index as usize).context("页面已过期")?;
            let mut tests = vec![];
            for (n, f) in fields.iter().enumerate() {
                if f["primary"] != true {
                    continue;
                }
                ensure!(!old[n].is_null(), "主键不完整");
                tests.push(format!("{}={}", d.ident(text(f, "name")), d.lit(&old[n])?));
            }
            ensure!(!tests.is_empty(), "缺少主键");
            where_sql = format!(" WHERE {}", tests.join(" AND "));
        }
        if let Some(changes) = edit["changes"].as_object() {
            for (k, v) in changes {
                let f = fields.get(k.parse::<usize>()?).context("无效字段")?;
                ensure!(
                    f["generated"] != true && (add || f["primary"] != true),
                    "不允许修改此字段"
                );
                if v["useDefault"] == true && add {
                    continue;
                }
                let value = if v["useDefault"] == true {
                    if d == Lite {
                        f["defaultSql"].as_str().unwrap_or("NULL").to_string()
                    } else {
                        "DEFAULT".into()
                    }
                } else if d == My
                    && i["preview"] != true
                    && v.as_str().is_some_and(|s| s.len() > 4096)
                {
                    let text = v.as_str().unwrap();
                    ensure!(!text.contains('\0'), "字符串包含空字符");
                    params.push(mysql::Value::Bytes(text.as_bytes().to_vec()));
                    "CONVERT(? USING utf8mb4)".into()
                } else {
                    d.lit(v)?
                };
                cols.push(d.ident(text(f, "name")));
                values.push(value);
            }
        }
        let stmt = if add {
            if cols.is_empty() {
                format!(
                    "INSERT INTO {name} {}",
                    if d == My {
                        "() VALUES ()"
                    } else {
                        "DEFAULT VALUES"
                    }
                )
            } else {
                format!(
                    "INSERT INTO {name} ({}) VALUES ({})",
                    cols.join(","),
                    values.join(",")
                )
            }
        } else if edit["deleted"] == true {
            format!("DELETE FROM {name}{where_sql}")
        } else {
            ensure!(!cols.is_empty(), "没有可修改字段");
            let patch = cols
                .iter()
                .zip(&values)
                .map(|(c, v)| format!("{c}={v}"))
                .collect::<Vec<_>>()
                .join(",");
            format!("UPDATE {name} SET {patch}{where_sql}")
        };
        sql.push(Statement {
            index,
            sql: stmt,
            predicate: where_sql,
            params,
        });
    }
    Ok(sql)
}
pub fn page(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    let token = required(i, "token")?;
    if cmd == "tables_release_page" {
        lock(&state.pages)?.remove(token);
        return Ok(ok());
    }
    let p = lock(&state.pages)?
        .get(token)
        .cloned()
        .context("页面已释放，请刷新")?;
    if cmd == "tables_stage_text" {
        return stage_text(&p, i);
    }
    if cmd == "tables_read_cells" {
        if let Some(offset) = i["textOffset"].as_u64() {
            let row = i["indices"][0].as_u64().context("行号无效")? as usize;
            let col = i["columns"][0].as_u64().context("列号无效")? as usize;
            let value = p
                .rows
                .get(row)
                .and_then(|r| r[col].as_str())
                .context("文本不存在")?;
            return text_chunk(value, offset as usize);
        }
        if let Some(term) = i["findText"].as_str() {
            let mut matches = vec![];
            for cell in array(i, "cells") {
                let row = cell[0].as_u64().context("行号无效")? as usize;
                let col = cell[1].as_u64().context("列号无效")? as usize;
                if let Some(value) = p.rows.get(row).and_then(|r| r[col].as_str()) {
                    if value.to_lowercase().contains(term) {
                        matches.push(cell);
                    }
                }
            }
            return Ok(json!({"success":true,"matches":matches}));
        }
        let mut rows = vec![];
        for idx in array(i, "indices") {
            let row = p
                .rows
                .get(idx.as_u64().context("行号无效")? as usize)
                .context("记录不存在")?;
            let mut selected = vec![];
            for col in array(i, "columns") {
                selected.push(row[col.as_u64().context("列号无效")? as usize].clone())
            }
            rows.push(selected);
        }
        return Ok(json!({"success":true,"rows":rows}));
    }
    let staged;
    let i = if cmd == "tables_change_page" && i["upload"].is_string() {
        staged = take_text(&p, i)?;
        &staged
    } else {
        i
    };
    let cfg = connections::config(&*lock(&state.db)?, p.conn)?;
    ensure!(
        cmd == "tables_rebase_page" || cfg["environment"] != "production" || i["unlocked"] == true,
        "生产环境只读，请先解锁"
    );
    let client = state.client(p.conn, text(&p.input, "databaseName"), false)?;
    let mut db = lock(&client)?;
    let d = db.kind();
    let name = d.table(&p.input)?;
    if cmd == "tables_rebase_page" {
        let mut updated = Page {
            pending: Mutex::default(),
            input: p.input.clone(),
            rows: p.rows.clone(),
            table: p.table.clone(),
            conn: p.conn,
        };
        for conflict in array(i, "conflicts") {
            let index = conflict["index"].as_u64().context("冲突记录无效")? as usize;
            let old = p.rows.get(index).context("无效行号")?;
            for (j, f) in array(&p.table, "columns").iter().enumerate() {
                if f["primary"] == true {
                    ensure!(old[j] == conflict["current"][j], "主键已改变，请刷新")
                }
            }
            updated.rows[index] = conflict["current"].clone();
        }
        let result = json!({"success":true,"rows":display_rows(&updated.rows, p.input["compactText"] == true)});
        lock(&state.pages)?.insert(token.to_owned(), Arc::new(updated));
        return Ok(result);
    }
    let statements = commands(&p, i, d)?;
    if i["preview"] == true {
        let sql = statements
            .iter()
            .map(|s| format!("{};", s.sql))
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(json!({"success":true,"sql":sql}));
    }
    ensure!(
        catalog::table(&mut db, &p.input)? == p.table,
        "表结构已变化，请刷新"
    );
    ensure!(
        d != My || text(&p.table, "engine").eq_ignore_ascii_case("innodb"),
        "当前引擎无法保证整批事务"
    );
    db.command(if d == Lite {
        "BEGIN IMMEDIATE"
    } else {
        "BEGIN"
    })?;
    let result = (|| -> Result<Value> {
        let mut conflicts = vec![];
        let cols = array(&p.table, "columns")
            .iter()
            .map(|f| d.ident(text(f, "name")))
            .collect::<Vec<_>>()
            .join(",");
        for Statement {
            index, predicate, ..
        } in &statements
        {
            if *index < 0 {
                continue;
            }
            let sql = format!(
                "SELECT {cols} FROM {name}{predicate} LIMIT 2{}",
                if d == Lite { "" } else { " FOR UPDATE" }
            );
            let current = db.exec(&sql, 2)?.rows;
            if current.len() != 1 || current[0] != p.rows[*index as usize] {
                conflicts.push(json!({"index":index,"current":current.first()}));
            }
        }
        if !conflicts.is_empty() {
            return Ok(json!({"success":false,"conflicts":conflicts,"message":"原始记录已变化"}));
        }
        for Statement { sql, params, .. } in statements {
            let affected = if params.is_empty() {
                db.exec(&sql, 0)?.affected
            } else if let Db::My(conn) = &mut *db {
                conn.exec_drop(&sql, mysql::Params::Positional(params))?;
                conn.affected_rows()
            } else {
                bail!("当前连接不支持此参数类型")
            };
            ensure!(affected <= 1, "影响行数异常");
        }
        Ok(json!({"success":true,"message":"修改已保存"}))
    })();
    if result.as_ref().is_ok_and(|v| v["success"] == true) {
        if let Err(error) = db.command("COMMIT") {
            db.command("ROLLBACK")
                .with_context(|| format!("提交失败且无法回滚，请断开重连并核对结果：{error}"))?;
            return Err(error.context("提交失败，已回滚"));
        }
        lock(&state.pages)?.remove(token);
    } else {
        db.command("ROLLBACK")?;
    }
    result
}

#[cfg(test)]
mod large_text_tests {
    use super::*;

    #[test]
    fn staged_mysql_text_uses_a_bound_parameter() -> Result<()> {
        let page = Page {
            conn: 1,
            input: json!({"tableName":"books"}),
            table: json!({"columns":[{"name":"id","primary":true},{"name":"booktext"}]}),
            rows: vec![json!([7, "old"])],
            pending: Mutex::default(),
        };
        let first = "正文🙂".repeat(20000);
        let units = first.encode_utf16().count();
        let last = "'<p>End</p>";
        let chunk = json!({"upload":"a","key":0,"offset":0,"chunk":first});
        let input = json!({"upload":"a","edits":[{"index":0,"changes":{"1":{"stagedText":0,"length":units+last.len()}}}]});
        stage_text(&page, &chunk)?;
        assert!(
            stage_text(
                &page,
                &json!({"upload":"a","key":0,"offset":1,"chunk":last})
            )
            .is_err()
        );
        assert!(take_text(&page, &input).is_err());
        stage_text(&page, &chunk)?;
        stage_text(
            &page,
            &json!({"upload":"a","key":0,"offset":units,"chunk":last}),
        )?;
        let full = take_text(&page, &input)?;
        assert!(take_text(&page, &input).is_err());
        let sql = commands(&page, &full, My)?;
        assert_eq!(sql.len(), 1);
        assert!(sql[0].sql.contains("CONVERT(? USING utf8mb4)"));
        assert!(sql[0].sql.len() < 128);
        assert_eq!(
            sql[0].params,
            vec![mysql::Value::Bytes((first + last).into_bytes())]
        );
        Ok(())
    }

    #[test]
    fn cached_page_searches_beyond_preview() -> Result<()> {
        let state = Backend::new(rusqlite::Connection::open_in_memory()?);
        let text = "正文".repeat(6000) + "EndOfBook";
        let data = engine::Data {
            rows: vec![json!([1, text])],
            ..Default::default()
        };
        let result = cache_page(
            &state,
            &json!({"connectionId":1,"compactText":true}),
            json!({"columns":[]}),
            data,
            None,
            false,
            String::new(),
            Instant::now(),
        )?;
        assert_eq!(result["rows"][0][1]["deferred"], "text");
        let token = &result["token"];
        let search = page(
            &state,
            "tables_read_cells",
            &json!({"token":token,"findText":"endofbook","cells":[[0,1]]}),
        )?;
        assert_eq!(search["matches"], json!([[0, 1]]));
        let full = page(
            &state,
            "tables_read_cells",
            &json!({"token":token,"indices":[0],"columns":[1]}),
        )?;
        assert_eq!(full["rows"][0][0], text);
        Ok(())
    }

    #[test]
    fn preview_and_chunks_preserve_unicode() {
        let text = "文🙂".repeat(50000);
        let rows = vec![json!([null, "short", text])];
        let preview = display_rows(&rows, true);
        assert_eq!(preview[0][2]["preview"], "文🙂".repeat(60));
        assert_eq!(preview[0][2]["bytes"], text.len());
        assert_eq!(preview[0][1], "short");
        assert!(preview[0][0].is_null());
        assert_eq!(display_rows(&rows, false)[0][2], text);
        let mut full = String::new();
        while full.len() < text.len() {
            let result = text_chunk(&text, full.len()).unwrap();
            full.push_str(result["chunk"].as_str().unwrap());
            assert_eq!(result["end"], full.len());
        }
        assert_eq!(full, text);
        assert!(text_chunk(&text, 1).is_err());
    }
}
