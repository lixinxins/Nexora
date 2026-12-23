use crate::*;
use engine::{Db, Dialect::*};
use std::collections::BTreeMap;

fn value(v: &Value) -> String {
    v.as_str().map(String::from).unwrap_or_else(|| {
        if v.is_null() {
            String::new()
        } else {
            v.to_string()
        }
    })
}
fn yes(v: &Value) -> bool {
    matches!(value(v).as_str(), "1" | "YES" | "true" | "t")
}

pub fn fields(db: &mut Db, i: &Value, one: bool) -> Result<BTreeMap<(String, String), Value>> {
    let d = db.kind();
    let filter = if !one {
        String::new()
    } else {
        let t = d.lit(&i["tableName"])?;
        match d {
            Lite => format!(" AND t.name={t}"),
            My => format!(" AND t.table_name={t}"),
            Pg => format!(
                " AND t.table_name={t} AND t.table_schema={}",
                d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?
            ),
        }
    };
    read_fields(db, &filter, one)
}

pub(crate) fn selected_fields(
    db: &mut Db,
    loc: &Value,
    names: &str,
) -> Result<BTreeMap<String, Value>> {
    let filter = match db.kind() {
        Lite => format!(" AND t.name IN ({names})"),
        My => format!(" AND t.table_name IN ({names})"),
        Pg => format!(
            " AND t.table_schema={} AND t.table_name IN ({names})",
            Pg.lit(&json!(loc["schemaName"].as_str().unwrap_or("public")))?
        ),
    };
    Ok(read_fields(db, &filter, false)?
        .into_iter()
        .map(|((_, name), table)| (name, table))
        .collect())
}

fn read_fields(db: &mut Db, filter: &str, one: bool) -> Result<BTreeMap<(String, String), Value>> {
    let d = db.kind();
    let sql=match d {
        Lite=>format!("SELECT 'main',t.name,t.type,c.name,c.type,c.pk>0,c.[notnull]=0 AND c.pk=0,c.dflt_value,c.hidden>1,
            c.pk=1 AND upper(c.type)='INTEGER' AND instr(upper(t.sql),'AUTOINCREMENT')>0,'',t.sql,''
            FROM sqlite_schema t JOIN pragma_table_xinfo(t.name) c
            WHERE t.type IN ('table','view') AND t.name NOT LIKE 'sqlite!_%' ESCAPE '!' AND c.hidden<>1 {filter} ORDER BY t.name,c.cid"),
        My=>format!("SELECT t.table_schema,t.table_name,t.table_type,c.column_name,c.column_type,c.column_key='PRI',c.is_nullable,c.column_default,
            c.extra LIKE '%STORED GENERATED%' OR c.extra LIKE '%VIRTUAL GENERATED%',c.extra LIKE '%auto_increment%',c.column_comment,t.table_comment,t.engine,c.extra
            FROM information_schema.tables t JOIN information_schema.columns c ON t.table_schema=c.table_schema AND t.table_name=c.table_name
            WHERE t.table_schema=DATABASE() {filter} ORDER BY t.table_name,c.ordinal_position"),
        Pg=>format!("SELECT t.table_schema,t.table_name,t.table_type,c.column_name,format_type(a.atttypid,a.atttypmod),
            EXISTS(SELECT 1 FROM pg_index k WHERE k.indrelid=x.oid AND k.indisprimary AND a.attnum=ANY(k.indkey)),
            c.is_nullable,c.column_default,c.is_generated='ALWAYS',c.is_identity='YES' OR c.column_default LIKE 'nextval(%',
            col_description(x.oid,a.attnum),obj_description(x.oid),'',c.identity_generation
            FROM information_schema.tables t JOIN information_schema.columns c USING(table_schema,table_name)
            JOIN pg_namespace n ON n.nspname=t.table_schema JOIN pg_class x ON x.relnamespace=n.oid AND x.relname=t.table_name
            JOIN pg_attribute a ON a.attrelid=x.oid AND a.attname=c.column_name
            WHERE t.table_schema NOT IN ('pg_catalog','information_schema') AND t.table_schema NOT LIKE 'pg_toast%' {filter}
            ORDER BY t.table_schema,t.table_name,c.ordinal_position")
    };
    let mut tables = BTreeMap::new();
    let data = db.exec(&sql, 200000)?;
    ensure!(!data.truncated, "元数据过多，请按表读取");
    for row in data.rows {
        let schema = value(&row[0]);
        let name = value(&row[1]);
        let t=tables.entry((schema.clone(),name.clone())).or_insert_with(||{
            let mut table=json!({"name":name,"isView":value(&row[2]).eq_ignore_ascii_case("view"),"columns":[],"indexes":[],"foreignKeys":[],"checks":[],"triggers":[],
                "comment":if d==Lite{String::new()}else{value(&row[11])},"engine":value(&row[12])});
            if d==Pg{table["schemaName"]=json!(schema);}
            if d==Lite && one{table["source"]=row[11].clone();}
            table
        });
        let pk = yes(&row[5]);
        t["columns"].as_array_mut().unwrap().push(json!({
            "name":row[3],"type":value(&row[4]).to_uppercase(),"primary":pk,"isPrimaryKey":pk,"nullable":yes(&row[6]),
            "extra":row[13],"defaultSql":row[7],"generated":yes(&row[8]),"auto":yes(&row[9]),"comment":value(&row[10]),"indexes":[]
        }));
    }
    Ok(tables)
}

pub fn detail(db: &mut Db, i: &Value) -> Result<Value> {
    let mut out = engine::empty_database(text(i, "databaseName"));
    let mut tables = fields(db, i, false)?;
    let sql=match db.kind(){
        Lite=>"SELECT 'main',tbl_name,type,name FROM sqlite_schema WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite!_%' ESCAPE '!'",
        My=>"SELECT DISTINCT table_schema,table_name,'index',index_name FROM information_schema.statistics WHERE table_schema=DATABASE()
            UNION ALL SELECT trigger_schema,event_object_table,'trigger',trigger_name FROM information_schema.triggers WHERE trigger_schema=DATABASE()
            UNION ALL SELECT routine_schema,'',lower(routine_type),routine_name FROM information_schema.routines WHERE routine_schema=DATABASE()",
        Pg=>"SELECT schemaname,tablename,'index',indexname FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog','information_schema')
            UNION ALL SELECT trigger_schema,event_object_table,'trigger',trigger_name FROM information_schema.triggers
            UNION ALL SELECT routine_schema,'',lower(routine_type),routine_name FROM information_schema.routines WHERE routine_schema NOT IN ('pg_catalog','information_schema')"
    };
    let mut schemas: BTreeMap<String, Value> = BTreeMap::new();
    if db.kind() == Pg {
        let sql = "SELECT nspname FROM pg_namespace WHERE nspname NOT IN ('information_schema','pg_catalog') AND nspname NOT LIKE 'pg_%' AND has_schema_privilege(oid,'USAGE') ORDER BY 1";
        for row in db.exec(sql, 10000)?.rows {
            let schema = value(&row[0]);
            schemas.insert(schema.clone(), engine::empty_database(&schema));
        }
    }
    for r in db.exec(sql, 100000)?.rows {
        let schema = value(&r[0]);
        let k = match value(&r[2]).as_str() {
            "index" => "indexes",
            "trigger" => "triggers",
            "function" => "functions",
            "procedure" => "procedures",
            _ => continue,
        };
        if let Some(t) = tables.get_mut(&(schema.clone(), value(&r[1]))) {
            t[k].as_array_mut().unwrap().push(r[3].clone());
        }
        let scope = if db.kind() == Pg {
            schemas
                .entry(schema.clone())
                .or_insert_with(|| engine::empty_database(&schema))
        } else {
            &mut out
        };
        scope[k].as_array_mut().unwrap().push(r[3].clone());
    }
    for ((schema, name), table) in tables {
        let scope = if db.kind() == Pg {
            schemas
                .entry(schema.clone())
                .or_insert_with(|| engine::empty_database(&schema))
        } else {
            &mut out
        };
        if table["isView"] == true {
            scope["views"].as_array_mut().unwrap().push(json!(name));
        } else {
            scope["tables"].as_array_mut().unwrap().push(table);
        }
    }
    if !schemas.is_empty() {
        out["schemas"] = Value::Array(schemas.into_values().collect());
    }
    Ok(out)
}
pub fn table(db: &mut Db, i: &Value) -> Result<Value> {
    fields(db, i, true)?
        .into_values()
        .next()
        .context("未找到数据表或视图")
}

pub fn processes(db: &mut Db, cmd: &str, i: &Value) -> Result<Value> {
    if cmd == "connections_kill_process" {
        let pid = value(&i["processId"]).parse::<u32>()?;
        match db.kind() {
            Lite => bail!("SQLite 不支持终止远程进程"),
            My => db.command(&format!("KILL {pid}"))?,
            Pg => {
                let data = db.exec(&format!("SELECT pg_terminate_backend({pid})"), 1)?;
                ensure!(yes(&data.rows[0][0]), "终止进程失败");
            }
        }
        return Ok(ok());
    }
    let sql = match db.kind() {
        Pg => {
            "SELECT pid,usename,client_addr,datname,state,EXTRACT(epoch FROM(now()-query_start))::bigint,state,query FROM pg_stat_activity WHERE pid<>pg_backend_pid()"
        }
        My => "SHOW FULL PROCESSLIST",
        Lite => return Ok(json!({"success":true,"processes":[]})),
    };
    let processes:Vec<_>=db.exec(sql,5000)?.rows.iter().map(|r|json!({"id":value(&r[0]).parse::<u64>().ok(),"user":r[1],"host":r[2],"db":r[3],"command":r[4],"time":value(&r[5]).parse::<i64>().unwrap_or(0),"state":r[6],"info":r[7]})).collect();
    Ok(json!({"success":true,"processes":processes}))
}
pub fn modify(state: &Backend, db: &mut Db, cmd: &str, i: &Value) -> Result<Value> {
    let d = db.kind();
    if cmd == "databases_list_charsets" {
        if d != My {
            return Ok(
                json!({"success":true,"charsets":[{"name":"UTF8","defaultCollation":"default","collations":["default"]}]}),
            );
        }
        let mut options = BTreeMap::new();
        for row in db.exec("SHOW COLLATION", 5000)?.rows {
            let charset = value(&row[1]);
            let v = options.entry(charset.clone()).or_insert_with(
                || json!({"name":charset,"defaultCollation":row[0],"collations":[]}),
            );
            if row[3] == "Yes" {
                v["defaultCollation"] = row[0].clone();
            }
            v["collations"].as_array_mut().unwrap().push(row[0].clone());
        }
        return Ok(json!({"success":true,"charsets":options.into_values().collect::<Vec<_>>()}));
    }
    if cmd.starts_with("databases_") {
        ensure!(d != Lite, "SQLite 使用独立数据库文件");
        let opts = if d == My && cmd != "databases_delete" {
            format!(
                " CHARACTER SET {} COLLATE {}",
                d.ident(required(i, "charset")?),
                d.ident(required(i, "collation")?)
            )
        } else {
            String::new()
        };
        let sql = match cmd {
            "databases_create" => {
                format!("CREATE DATABASE {}{opts}", d.ident(required(i, "name")?))
            }
            "databases_delete" => {
                format!("DROP DATABASE {}", d.ident(required(i, "databaseName")?))
            }
            _ => {
                let name = d.ident(required(i, "name")?);
                let old = d.ident(required(i, "currentName")?);
                if d == My {
                    ensure!(name == old, "MySQL 不支持直接重命名数据库");
                    format!("ALTER DATABASE {old}{opts}")
                } else {
                    format!("ALTER DATABASE {old} RENAME TO {name}")
                }
            }
        };
        db.command(&sql)?;
        let key = id(i)?;
        if cmd == "databases_delete" || (cmd == "databases_update" && i["currentName"] != i["name"])
        {
            let old = if cmd == "databases_delete" {
                text(i, "databaseName")
            } else {
                text(i, "currentName")
            };
            let _ = lock(&state.db)?.execute(
                "DELETE FROM workspace_database_stats WHERE connection_id=? AND database_name=?",
                rusqlite::params![key, old],
            );
        }
        let names = db.names()?;
        lock(&state.open)?.insert(key, names);
        return Ok(ok());
    }
    let qualified = |name: &str| d.table(&json!({"schemaName":i["schemaName"],"tableName":name}));
    if cmd == "sidebar_object_action" {
        let name = required(i, "objectName")?;
        let object = qualified(name)?;
        let lit = d.lit(&json!(name))?;
        let schema = d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
        match (text(i, "op"), text(i, "type")) {
            ("toggle", "trigger") if d == Pg => {
                let (table, enabled) = trigger(db, i, &schema, &lit)?;
                let op = if enabled { "DISABLE" } else { "ENABLE" };
                db.command(&format!(
                    "ALTER TABLE {} {op} TRIGGER {}",
                    qualified(&table)?,
                    d.ident(name)
                ))?;
                return Ok(
                    json!({"success":true,"message":if enabled{"已禁用触发器"}else{"已启用触发器"}}),
                );
            }
            ("execute", ty @ ("function" | "procedure")) if d != Lite => {
                let call = if ty == "function" { "SELECT" } else { "CALL" };
                let params = if d == My {
                    format!(
                        "SELECT parameter_mode FROM information_schema.parameters WHERE specific_schema=DATABASE() AND specific_name={lit} AND routine_type='{}' AND ordinal_position>0 ORDER BY ordinal_position",
                        ty.to_uppercase()
                    )
                } else {
                    let kind = if ty == "function" {
                        "FUNCTION"
                    } else {
                        "PROCEDURE"
                    };
                    let routine=db.exec(&format!("SELECT specific_name FROM information_schema.routines WHERE routine_schema={schema} AND routine_name={lit} AND routine_type='{kind}'"),2)?;
                    ensure!(
                        routine.rows.len() == 1,
                        "存在多个重载或找不到定义，请指定参数类型"
                    );
                    format!(
                        "SELECT parameter_mode FROM information_schema.parameters WHERE specific_schema={schema} AND specific_name={} ORDER BY ordinal_position",
                        d.lit(&routine.rows[0][0])?
                    )
                };
                let mut args = vec![];
                let mut outputs = vec![];
                let mut setup = String::new();
                for (n, row) in db.exec(&params, 1000)?.rows.iter().enumerate() {
                    let arg = format!(":arg{}", n + 1);
                    if row[0] == "IN" {
                        args.push(arg);
                    } else if d == My {
                        let var = format!("@nexora_out{}", n + 1);
                        let val = if row[0] == "INOUT" {
                            arg
                        } else {
                            "NULL".into()
                        };
                        setup.push_str(&format!("SET {var} = {val};\n"));
                        args.push(var.clone());
                        outputs.push(var);
                    } else if row[0] == "INOUT" {
                        args.push(arg);
                    } else if ty == "procedure" {
                        args.push("NULL".to_string());
                    }
                }
                let mut sql = format!("{setup}{call} {object}({});", args.join(", "));
                if !outputs.is_empty() {
                    sql.push_str(&format!("\nSELECT {};", outputs.join(", ")));
                }
                return Ok(json!({"success":true,"sql":sql}));
            }
            _ => bail!("该数据库不支持此对象操作"),
        }
    }
    if cmd == "sidebar_definition" || cmd == "sidebar_delete_object" {
        let name = required(i, "objectName")?;
        let object = qualified(name)?;
        let ty = required(i, "type")?;
        ensure!(
            matches!(
                ty,
                "table"
                    | "view"
                    | "index"
                    | "trigger"
                    | "procedure"
                    | "function"
                    | "materialized view"
            ),
            "对象类型无效"
        );
        if d == My && ty == "index" {
            let lit = d.lit(&json!(name))?;
            let filter = if text(i, "tableName").is_empty() {
                String::new()
            } else {
                format!(" AND table_name={}", d.lit(&i["tableName"])?)
            };
            let data=db.exec(&format!("SELECT table_name,non_unique,column_name,sub_part,collation FROM information_schema.statistics WHERE table_schema=DATABASE() AND index_name={lit}{filter} ORDER BY table_name,seq_in_index"),10000)?;
            let first = data.rows.first().context("索引不存在")?;
            ensure!(
                !data.truncated && data.rows.iter().all(|r| r[0] == first[0]),
                "存在同名索引，请在所属表内操作"
            );
            let owner = d.ident(first[0].as_str().context("表名为空")?);
            let primary = name == "PRIMARY";
            if cmd == "sidebar_delete_object" {
                let drop = if primary {
                    format!("ALTER TABLE {owner} DROP PRIMARY KEY")
                } else {
                    format!("DROP INDEX {object} ON {owner}")
                };
                db.command(&drop)?;
                return Ok(ok());
            }
            let mut columns = vec![];
            for r in &data.rows {
                let mut col = d.ident(r[2].as_str().context("表达式索引请查看建表语句")?);
                if !r[3].is_null() {
                    col.push_str(&format!("({})", value(&r[3]).parse::<u32>()?));
                }
                if r[4] == "D" {
                    col.push_str(" DESC");
                }
                columns.push(col);
            }
            let cols = columns.join(", ");
            let unique = if yes(&first[1]) { "" } else { "UNIQUE " };
            let sql = if primary {
                format!("ALTER TABLE {owner} ADD PRIMARY KEY ({cols});")
            } else {
                format!("CREATE {unique}INDEX {object} ON {owner} ({cols});")
            };
            return Ok(json!({"success":true,"sql":sql}));
        }
        if d == Pg && ty == "trigger" && cmd == "sidebar_delete_object" {
            let (owner, _) = trigger(
                db,
                i,
                &d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?,
                &d.lit(&json!(name))?,
            )?;
            db.command(&format!(
                "DROP TRIGGER {} ON {}",
                d.ident(name),
                qualified(&owner)?
            ))?;
            return Ok(ok());
        }
        if cmd == "sidebar_delete_object" {
            db.command(&format!("DROP {} {object}", ty.to_uppercase()))?;
            return Ok(ok());
        }
        let mut target = i.clone();
        target["tableName"] = json!(name);
        let sql = if ty == "table" {
            designer::dispatch(state, db, "designer_get_design", &target)?["source"].clone()
        } else {
            let lit = d.lit(&json!(name))?;
            let schema = d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
            let (query, index) = match d {
                Lite => (format!("SELECT sql FROM sqlite_schema WHERE name={lit}"), 0),

                My => (
                    format!("SHOW CREATE {} {object}", ty.to_uppercase()),
                    if ty == "view" { 1 } else { 2 },
                ),
                Pg => match ty {
                    "index" => (
                        format!(
                            "SELECT indexdef FROM pg_indexes WHERE schemaname={schema} AND indexname={lit}"
                        ),
                        0,
                    ),
                    "view" | "materialized view" => (
                        format!(
                            "SELECT pg_get_viewdef({}::regclass,true)",
                            d.lit(&json!(object))?
                        ),
                        0,
                    ),
                    "trigger" => (
                        format!(
                            "SELECT pg_get_triggerdef(g.oid) FROM pg_trigger g JOIN pg_class c ON g.tgrelid=c.oid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname={schema} AND g.tgname={lit}"
                        ),
                        0,
                    ),
                    _ => (
                        format!(
                            "SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname={schema} AND p.proname={lit}"
                        ),
                        0,
                    ),
                },
            };
            let data = db.exec(&query, 2)?;
            ensure!(
                data.rows.len() == 1,
                "未找到唯一对象定义，请检查所属表或重载签名"
            );
            data.rows[0][index].clone()
        };
        ensure!(
            sql.as_str().is_some_and(|s| !s.is_empty()),
            "无法完整读取对象定义"
        );
        return Ok(json!({"success":true,"sql":sql}));
    }
    let clear = |t: &str| {
        if d == Lite {
            format!("DELETE FROM {t}")
        } else {
            format!("TRUNCATE TABLE {t}")
        }
    };
    let mut statements = vec![];
    match cmd {
        "tables_change_tables" => {
            ensure!(
                matches!(text(i, "action"), "delete" | "truncate"),
                "未知批量操作"
            );
            for n in array(i, "names") {
                let t = qualified(n.as_str().context("表名无效")?)?;
                statements.push(if i["action"] == "delete" {
                    format!("DROP TABLE {t}")
                } else {
                    clear(&t)
                });
            }
        }
        "tables_rename" => statements.push(format!(
            "ALTER TABLE {} RENAME TO {}",
            qualified(required(i, "currentTableName")?)?,
            d.ident(d.new_table_name(i, "newTableName")?)
        )),
        "tables_truncate" => statements.push(clear(&d.table(i)?)),
        "tables_delete" => statements.push(format!("DROP TABLE {}", d.table(i)?)),
        "tables_copy" => {
            let source = qualified(required(i, "sourceTableName")?)?;
            let target = qualified(d.new_table_name(i, "targetTableName")?)?;
            statements.push(match d {
                My => format!("CREATE TABLE {target} LIKE {source}"),
                Pg => format!("CREATE TABLE {target} (LIKE {source} INCLUDING ALL)"),
                Lite => {
                    let original = db.exec(
                        &format!(
                            "SELECT sql FROM sqlite_schema WHERE type='table' AND name={}",
                            d.lit(&i["sourceTableName"])?
                        ),
                        1,
                    )?;
                    let sql = original
                        .rows
                        .first()
                        .and_then(|r| r[0].as_str())
                        .context("找不到原表")?;
                    // Parentheses inside a quoted source name are not the column list.
                    let header = regex::Regex::new(
                        r#"(?i)^CREATE\s+TABLE\s+(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s("'`\[]+)\s*\("#,
                    )?;
                    let body = header.find(sql).context("原表定义不支持复制")?.end() - 1;
                    format!("CREATE TABLE {target} {}", &sql[body..])
                }
            });
            if i["includeData"] == true {
                statements.push(format!("INSERT INTO {target} SELECT * FROM {source}"));
            }
        }
        "sidebar_maintain" => {
            let t = d.table(i)?;
            let sql = match (d, text(i, "kind")) {
                (My, k @ ("check" | "repair" | "analyze" | "optimize")) => {
                    format!("{} TABLE {t}", k.to_uppercase())
                }
                (_, "analyze") => format!("ANALYZE {t}"),
                (Pg, "vacuum") => format!("VACUUM {t}"),
                (Pg, "reindex") => format!("REINDEX TABLE {t}"),
                (Lite, "reindex") => format!("REINDEX {t}"),
                (Lite, "vacuum") => "VACUUM".into(),
                _ => bail!("当前引擎不支持此维护操作"),
            };
            let start = std::time::Instant::now();
            let result = db.exec(&sql, 1000);
            let duration = start.elapsed().as_millis();
            return Ok(match result {
                Ok(data) => json!({
                    "success": true, "sql":sql, "durationMs":duration,
                    "rows":data.objects(), "truncated":data.truncated
                }),
                Err(err) => json!({
                    "success":false, "sql":sql, "durationMs":duration,
                    "message":format!("{err:#}")
                }),
            });
        }
        _ => bail!("不支持此操作"),
    }
    let atomic = d != My && statements.len() > 1;
    if atomic {
        db.command("BEGIN")?;
    }
    for sql in statements {
        if let Err(err) = db.command(&sql) {
            if atomic {
                db.command("ROLLBACK")?;
            }
            return Err(err);
        }
    }
    if atomic {
        db.command("COMMIT")?;
    }
    Ok(ok())
}

fn trigger(db: &mut Db, i: &Value, schema: &str, lit: &str) -> Result<(String, bool)> {
    let owner = if text(i, "tableName").is_empty() {
        String::new()
    } else {
        format!(" AND c.relname={}", db.kind().lit(&i["tableName"])?)
    };
    let result=db.exec(&format!("SELECT c.relname,g.tgenabled FROM pg_trigger g JOIN pg_class c ON c.oid=g.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname={schema} AND g.tgname={lit} AND NOT g.tgisinternal{owner}"),2)?;
    ensure!(
        result.rows.len() == 1,
        "触发器不存在或同名，请在所属表内操作"
    );
    Ok((value(&result.rows[0][0]), result.rows[0][1] != "D"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maintenance_returns_sql_and_errors() -> Result<()> {
        let state = Backend::new(Connection::open_in_memory()?);
        let mut db = Db::Lite(Connection::open_in_memory()?);
        let input = json!({"tableName":"order log","kind":"analyze"});
        let failed = modify(&state, &mut db, "sidebar_maintain", &input)?;
        assert_eq!(failed["success"], false);
        assert!(failed["message"].as_str().is_some_and(|s| !s.is_empty()));
        db.command(r#"CREATE TABLE "order log" (id INTEGER)"#)?;
        let done = modify(&state, &mut db, "sidebar_maintain", &input)?;
        assert_eq!(done["success"], true);
        assert_eq!(done["sql"], r#"ANALYZE "order log""#);
        assert_eq!(done["rows"], json!([]));
        assert!(done["durationMs"].is_number());
        Ok(())
    }

    #[test]
    fn table_name_copy_and_rename() -> Result<()> {
        let state = Backend::new(Connection::open_in_memory()?);
        let mut db = Db::Lite(Connection::open_in_memory()?);
        let source = "2026 订单(副本)\".#";
        let target = "sqlite-订单 (测试)";
        db.command(&format!("CREATE TABLE {} (id INTEGER)", Lite.ident(source)))?;
        db.command(&format!("INSERT INTO {} VALUES (42)", Lite.ident(source)))?;
        modify(
            &state,
            &mut db,
            "tables_copy",
            &json!({
                "sourceTableName":source,"targetTableName":target,"includeData":true
            }),
        )?;
        assert_eq!(
            table(&mut db, &json!({"tableName":target}))?["name"],
            target
        );
        let renamed = "select.用户@'#$";
        modify(
            &state,
            &mut db,
            "tables_rename",
            &json!({
                "currentTableName":target,"newTableName":renamed
            }),
        )?;
        let rows = db.exec(&format!("SELECT id FROM {}", Lite.ident(renamed)), 1)?;
        assert_eq!(rows.rows[0][0], 42);
        assert!(
            Pg.new_table_name(&json!({"name":"中".repeat(22)}), "name")
                .is_err()
        );
        assert!(
            My.new_table_name(&json!({"name":"a".repeat(65)}), "name")
                .is_err()
        );
        assert!(
            Lite.new_table_name(&json!({"name":"SQLITE_internal"}), "name")
                .is_err()
        );
        Ok(())
    }

    #[test]
    #[ignore = "需要独立的本地临时 MySQL 套接字"]
    fn temporary_mysql() -> Result<()> {
        let path = std::env::var("NEXORA_TEST_MYSQL_SOCKET")?;
        ensure!(
            path.contains("nexora-test-") && path.ends_with("/mysql.sock"),
            "只接受临时测试实例"
        );
        let opts = mysql::OptsBuilder::new()
            .user(Some("root"))
            .socket(Some(path))
            .prefer_socket(true);
        let mut db = Db::My(mysql::Conn::new(opts)?);
        let state = Backend::new(Connection::open_in_memory()?);
        db.command("CREATE DATABASE nexora_temp")?;
        db.command("USE nexora_temp")?;
        db.command("CREATE TABLE t(id INT PRIMARY KEY, name VARCHAR(40), INDEX ix(name))")?;
        db.command("INSERT INTO t VALUES (1,'sample')")?;
        let input = json!({"tableName":"t","type":"index","objectName":"ix"});
        let def = modify(&state, &mut db, "sidebar_definition", &input)?;
        assert!(text(&def, "sql").contains("INDEX"));
        let t = table(&mut db, &input)?;
        assert_eq!(t["columns"][0]["primary"], true);
        let design = designer::dispatch(&state, &mut db, "designer_get_design", &input)?;
        assert_eq!(design["design"]["indexes"][0]["name"], "ix");
        modify(&state, &mut db, "sidebar_delete_object", &input)?;
        db.command(
            "CREATE PROCEDURE p(OUT n INT) BEGIN SELECT 1 AS x; SELECT 2 AS y; SET n=42; END",
        )?;
        let data = db.stream("CALL p(@out)", 1)?;
        assert_eq!(data.names, vec!["x"]);
        assert_eq!(data.outputs[0].names, vec!["y"]);
        assert_eq!(db.exec("SELECT @out", 1)?.count()?, 42);
        let action = modify(
            &state,
            &mut db,
            "sidebar_object_action",
            &json!({"objectName":"p","type":"procedure","op":"execute"}),
        )?;
        assert!(text(&action, "sql").contains("SELECT @nexora_out1"));
        Ok(())
    }
}
