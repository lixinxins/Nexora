use super::*;
use engine::Dialect::*;
use std::collections::BTreeMap;
pub(super) fn fingerprint(v: &Value) -> String {
    openssl::sha::sha256(v.to_string().as_bytes())
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}
fn endpoint(base: &Value, name: &str) -> Value {
    let mut i = base.clone();
    i["tableName"] = json!(name);
    i
}
pub(super) fn snapshot(job: &Job, i: &Value) -> Result<Value> {
    let mut out = ok();
    let detailed = i["mode"] == "schema";
    for side in ["source", "target"] {
        if side == "target" && !detailed {
            break;
        }
        let base = &i[side];
        let label = if side == "source" {
            "源端"
        } else {
            "目标端"
        };
        job.check()?;
        job.progress(
            &format!("读取{label}对象列表 · {}", text(base, "databaseName")),
            0,
            0,
            false,
        )?;
        let conn = client(job.state, base)?;
        let mut db = lock(&conn)?;
        let _watch = job.watch(base, &db)?;
        if i["mode"] == "er" && !array(i, "requested").is_empty() {
            let mut details = vec![];
            for (n, t) in array(i, "requested").iter().enumerate() {
                job.check()?;
                let name = t.as_str().context("缺少数据表名")?;
                job.progress_in(
                    &format!("正在读取 {name}"),
                    n,
                    array(i, "requested").len(),
                    false,
                    "tables",
                )?;
                details.push(designer::inspect(&mut db, &endpoint(base, name))?["design"].take());
            }
            out[side] = json!({"tables":details});
            return Ok(out);
        }
        let detail = catalog::detail(&mut db, base)?;
        let scope = if db.kind() == Pg {
            array(&detail, "schemas")
                .iter()
                .find(|v| v["name"] == base["schemaName"].as_str().unwrap_or("public"))
                .context("所选模式不存在")?
        } else {
            &detail
        };
        let tables = array(scope, "tables");
        let mut list = vec![];
        let mut ordered = tables.iter().collect::<Vec<_>>();
        if i["mode"] == "er" {
            ordered.sort_by_key(|t| t["name"] != base["tableName"]);
        }
        for (n, t) in ordered.into_iter().enumerate() {
            if i["mode"] == "er" && n >= 80 {
                let cols=array(t,"columns").iter().enumerate().map(|(index,c)|json!({"name":c["name"],"type":c["type"],"_id":format!("c{index}"),"primaryKey":c["primary"]})).collect::<Vec<_>>();
                list.push(json!({"tableName":t["name"],"columns":cols,"foreignKeys":[],"indexes":[],"lazy":true}));
                continue;
            }
            job.check()?;
            let name = required(t, "name")?;
            job.progress_in(
                &format!("读取{label}表结构 · {name}"),
                n,
                tables.len(),
                false,
                "tables",
            )?;
            let mut item = designer::inspect(&mut db, &endpoint(base, name))?;
            let mut design = item["design"].take();
            if detailed {
                design["stamp"] = json!(fingerprint(&item["version"]));
                design["ddl"] = item["source"].take();
            }
            list.push(design);
        }
        job.progress_in(
            &format!("{label}表结构读取完成"),
            tables.len(),
            tables.len(),
            false,
            "tables",
        )?;
        let mut objects = vec![];
        if detailed {
            for (group, kind) in [
                ("views", "view"),
                ("functions", "function"),
                ("procedures", "procedure"),
                ("triggers", "trigger"),
            ] {
                for name in array(scope, group) {
                    job.check()?;
                    job.progress(
                        &format!(
                            "读取{label}对象定义 · {}",
                            name.as_str().unwrap_or_default()
                        ),
                        0,
                        0,
                        false,
                    )?;
                    let mut req = base.clone();
                    req["objectName"] = name.clone();
                    req["type"] = json!(kind);
                    match catalog::modify(job.state, &mut db, "sidebar_definition", &req) {
                        Ok(def) => objects.push(json!({"name":name,"kind":kind,"sql":def["sql"]})),
                        Err(e) => {
                            objects.push(json!({"name":name,"kind":kind,"error":e.to_string()}))
                        }
                    }
                }
            }
        }
        out[side] = json!({"tables":list,"objects":objects});
    }
    out["message"] = json!("已读取数据库结构");
    Ok(out)
}

// 新旧库的 c0、c1 代表物理位置，必须按名称重新分配，防止列重排被识别为重命名。
fn align(d: Dialect, draft: &mut Value, base: &Value) -> Result<()> {
    let mut ids = BTreeMap::new();
    for (n, col) in draft["columns"]
        .as_array_mut()
        .context("缺少字段")?
        .iter_mut()
        .enumerate()
    {
        let old = array(base, "columns")
            .iter()
            .find(|v| v["name"] == col["name"]);
        let key = old
            .map(|c| c["_id"].clone())
            .unwrap_or_else(|| json!(format!("new{n}")));
        ids.insert(required(col, "_id")?.to_string(), key.clone());
        col["_id"] = key;
        if col["mode"] == "original"
            && !old.is_some_and(|c| {
                c["defaultValue"] == col["defaultValue"] && c["mode"] == "original"
            })
        {
            designer::normalize_default(d, col)?;
        }
    }
    for k in ["indexes", "foreignKeys"] {
        for obj in draft[k].as_array_mut().context("缺少约束")? {
            for prop in ["columns", "desc"] {
                if let Some(cols) = obj[prop].as_array_mut() {
                    for v in cols {
                        *v = ids
                            .get(v.as_str().context("表达式索引需要手工迁移")?)
                            .context("引用字段不存在")?
                            .clone();
                    }
                }
            }
            if let Some(old) = array(base, k).iter().find(|v| v["name"] == obj["name"]) {
                obj["_id"] = old["_id"].clone();
            }
        }
    }
    Ok(())
}
fn plans(
    state: &Backend,
    i: &Value,
    mut report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Vec<Value>> {
    let a = &i["source"];
    let b = &i["target"];
    let mut steps = vec![];
    let source = client(state, a)?;
    let target = client(state, b)?;
    ensure!(!array(i, "tables").is_empty(), "未选择表");
    let tables = array(i, "tables");
    for (index, selected) in tables.iter().enumerate() {
        let name = required(selected, "name")?;
        report(&format!("核对表结构 · {name}"), index, tables.len())?;
        let (d, original) = {
            let mut db = lock(&source)?;
            let _watch = watch::Watch::preview(state, i, a, &db)?;
            (db.kind(), designer::inspect(&mut db, &endpoint(a, name))?)
        };
        ensure!(
            fingerprint(&original["version"]) == selected["source"],
            "源表 {name} 已变化，请重新对比"
        );
        let mut db = lock(&target)?;
        let _watch = watch::Watch::preview(state, i, b, &db)?;
        ensure!(db.kind() == d, "跨方言结构差异请在编辑器中审核迁移");
        let mut req = endpoint(b, name);
        let exists = !catalog::fields(&mut db, &req, true)?.is_empty();
        let before = if exists {
            designer::inspect(&mut db, &req)?
        } else {
            Value::Null
        };
        ensure!(
            if exists {
                selected["target"] == fingerprint(&before["version"])
            } else {
                selected["target"].is_null()
            },
            "目标表 {name} 已变化，请重新对比"
        );
        let mut draft = original["design"].clone();
        let base = &before["design"];
        let names = array(&draft, "columns")
            .iter()
            .filter(|c| c["generated"] == true)
            .map(|c| text(c, "name"))
            .collect::<Vec<_>>();
        if !exists && (!names.is_empty() || d == Dialect::My) {
            let ddl = if d == Dialect::My {
                native::mysql(&original, &draft, &req, true)?
            } else {
                let clauses = generated::clauses(d, text(&original, "source"), &names)?;
                for col in draft["columns"].as_array_mut().context("缺少字段")? {
                    if col["generated"] == true {
                        col["mode"] = json!("none");
                    } else {
                        designer::normalize_default(d, col)?;
                    }
                }
                designer::create_with_generated(d, &req, &draft, false, &clauses)?
            };
            req["sql"] = json!(
                ddl.iter()
                    .map(|v| format!("{v};"))
                    .collect::<Vec<_>>()
                    .join("\n")
            );
            req["nativeCreate"] = json!(ddl);
            steps.push(req);
            continue;
        }
        if exists
            && (!names.is_empty()
                || array(base, "columns")
                    .iter()
                    .any(|c| c["generated"] == true))
        {
            let old_names = array(base, "columns")
                .iter()
                .filter(|c| c["generated"] == true)
                .map(|c| text(c, "name"))
                .collect::<Vec<_>>();
            ensure!(
                names == old_names
                    && generated::clauses(d, text(&original, "source"), &names)?
                        == generated::clauses(d, text(&before, "source"), &old_names)?,
                "表 {name} 生成列定义不同，请审核表达式后手动修改"
            );
        }
        if exists {
            ensure!(
                array(base, "columns")
                    .iter()
                    .all(|c| array(&draft, "columns")
                        .iter()
                        .any(|v| v["name"] == c["name"])),
                "{name} 会删除目标字段，已阻止自动同步，请在表设计中逐项确认"
            );
        }
        align(d, &mut draft, base)?;
        req["currentTableName"] = if exists { json!(name) } else { json!("") };
        req["version"] = before["version"].clone();
        req["draft"] = draft;
        let preview = designer::dispatch(state, &mut db, "designer_plan_design", &req)?;
        ensure!(
            !text(&preview, "sql").is_empty(),
            "{name} 没有可自动执行的结构变更，请查看定义"
        );
        req["sql"] = preview["sql"].clone();
        req["rebuild"] = preview["rebuild"].clone();
        steps.push(req);
    }
    report("已生成结构同步计划", steps.len(), tables.len())?;
    Ok(steps)
}
pub(super) fn preview(
    state: &Backend,
    i: &Value,
    report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Value> {
    let list = plans(state, i, report)?;
    Ok(
        json!({"success":true,"sql":list.iter().map(|v|text(v,"sql")).collect::<Vec<_>>().join("\n\n"),"planId":fingerprint(&json!(list)),"rebuild":list.iter().any(|v|v["rebuild"]==true)}),
    )
}
pub(super) fn apply(job: &Job, i: &Value) -> Result<Value> {
    let mut list = plans(job.state, i, |msg, n, total| {
        job.check()?;
        job.progress_in(msg, n, total, false, "tables")
    })?;
    ensure!(
        i["acknowledged"] == true && i["planId"] == fingerprint(&json!(list)),
        "结构计划已发生变化"
    );
    let handle = client(job.state, &i["target"])?;
    let count = list.len();
    for (n, req) in list.iter_mut().enumerate() {
        let result = (|| -> Result<()> {
            job.check()?;
            job.progress_in(
                &format!("同步表结构 · {}", text(req, "tableName")),
                n,
                count,
                false,
                "tables",
            )?;
            req["acknowledged"] = json!(true);
            let mut db = lock(&handle)?;
            let _watch = job.watch(req, &db)?;
            if let Some(ddl) = req["nativeCreate"].as_array() {
                let execute = |db: &mut Db| -> Result<()> {
                    for stmt in ddl {
                        job.check()?;
                        db.command(stmt.as_str().context("缺少建表语句")?)?;
                    }
                    Ok(())
                };
                if db.kind() == Dialect::My {
                    execute(&mut db)?;
                } else {
                    transfer::transaction(&mut db, execute)?;
                }
            } else {
                designer::dispatch(job.state, &mut db, "designer_apply_design", req)?;
            }
            Ok(())
        })();
        if let Err(e) = result {
            return Ok(
                json!({"success":false, "partial":n>0,"canceled":job.stop.load(Ordering::Acquire),
              "message":format!("第 {} 张表未完成，前 {n} 张表已提交，请核对目标。{e:#}",n+1)}),
            );
        }
        job.progress_in(
            &format!("结构已提交 · {}", text(req, "tableName")),
            n + 1,
            count,
            true,
            "tables",
        )?;
    }
    Ok(json!({"success":true,"message":format!("已同步 {count} 张表，请重新对比")}))
}

pub(super) fn routine(state: &Backend, i: &Value) -> Result<Value> {
    let handle = client(state, i)?;
    let mut db = lock(&handle)?;
    read_routine(state, &mut db, i)
}
fn read_routine(state: &Backend, db: &mut Db, i: &Value) -> Result<Value> {
    let d = db.kind();
    if i["op"] == "validate" {
        let sql = required(i, "sql")?;
        ensure!(
            regex::Regex::new(r"(?i)^\s*CREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\s+")?
                .is_match(sql),
            "请选择单条过程或函数定义"
        );
        let Db::Pg(pg, _) = db else {
            bail!("当前引擎仅支持发布时编译")
        };
        let mut tx = pg.transaction()?;
        tx.batch_execute(&format!(
            "SET LOCAL search_path TO {}",
            Pg.ident(i["schemaName"].as_str().unwrap_or("public"))
        ))?;
        let stmt = tx.prepare(sql)?;
        tx.execute(&stmt, &[])?;
        tx.rollback()?;
        return Ok(json!({"success":true,"message":"数据库已接受定义，校验事务已回滚"}));
    }
    let name = required(i, "objectName")?;
    let ty = required(i, "type")?;
    ensure!(
        matches!(ty, "procedure" | "function") && d != Lite,
        "此连接不支持存储过程"
    );
    let schema = if d == Pg {
        d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?
    } else {
        "DATABASE()".into()
    };
    let lit = d.lit(&json!(name))?;
    let mut restriction = String::new();
    let mut identity = String::new();
    let mut oid = 0u32;
    if d == Pg {
        let kind = if ty == "function" { "f" } else { "p" };
        let signatures=db.exec(&format!("SELECT p.oid::text,pg_get_function_identity_arguments(p.oid),p.proname||'_'||p.oid::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname={schema} AND p.proname={lit} AND p.prokind='{kind}' ORDER BY p.oid"),1000)?;
        if signatures.rows.len() > 1 && i["specific"].is_null() {
            return Ok(json!({"success":true,"overloads":signatures.rows}));
        }
        let row = signatures
            .rows
            .iter()
            .find(|row| i["specific"].is_null() || i["specific"] == row[2])
            .context("对象签名已变化，请重新选择")?;
        oid = row[0].as_str().context("对象编号无效")?.parse()?;
        identity = row[1].as_str().unwrap_or_default().to_owned();
        restriction = format!(" AND specific_name={}", Pg.lit(&row[2])?);
    }
    let specific=db.exec(&format!("SELECT specific_name FROM information_schema.routines WHERE routine_schema={schema} AND routine_name={lit} AND routine_type='{}'{restriction}",ty.to_uppercase()),2)?;
    ensure!(
        specific.rows.len() == 1,
        "无法读取对象，请检查权限或重新选择签名"
    );
    let key = d.lit(&specific.rows[0][0])?;
    let more = if d == My {
        format!(" AND routine_type='{}'", ty.to_uppercase())
    } else {
        String::new()
    };
    let params=db.exec(&format!("SELECT parameter_name,parameter_mode,data_type FROM information_schema.parameters WHERE specific_schema={schema} AND specific_name={key} AND ordinal_position>0{more} ORDER BY ordinal_position"),1000)?;
    let (definition, call) = if d == Pg {
        let def = db.exec(&format!("SELECT pg_get_functiondef({oid}::oid)"), 1)?;
        let args=db.exec(&format!("SELECT format_type(t,NULL) FROM pg_proc p CROSS JOIN LATERAL unnest(coalesce(p.proallargtypes,p.proargtypes::oid[])) WITH ORDINALITY a(t,n) WHERE p.oid={oid} ORDER BY n"),1000)?;
        ensure!(args.rows.len() == params.rows.len(), "参数签名不完整");
        let mut values = vec![];
        for (n, row) in params.rows.iter().enumerate() {
            if row[1] == "OUT" {
                if ty == "procedure" {
                    values.push("NULL".to_owned());
                }
            } else {
                values.push(format!(
                    "CAST(:arg{} AS {})",
                    n + 1,
                    args.rows[n][0].as_str().context("缺少类型")?
                ));
            }
        }
        let command = if ty == "procedure" { "CALL" } else { "SELECT" };
        let target = Pg.table(&json!({"schemaName":i["schemaName"],"tableName":name}))?;
        (
            def.rows.first().context("未找到定义")?[0].clone(),
            json!(format!("{command} {target}({});", values.join(", "))),
        )
    } else {
        let definition = catalog::modify(state, db, "sidebar_definition", i)?;
        let mut input = i.clone();
        input["op"] = json!("execute");
        let call = catalog::modify(state, db, "sidebar_object_action", &input)?;
        (definition["sql"].clone(), call["sql"].clone())
    };
    let permissions = if d == Pg {
        format!(
            "SELECT grantee,privilege_type FROM information_schema.routine_privileges WHERE specific_schema={schema} AND specific_name={key}"
        )
    } else {
        format!(
            "SELECT GRANTEE,PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE PRIVILEGE_TYPE IN ('EXECUTE','ALTER ROUTINE') UNION SELECT GRANTEE,PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE TABLE_SCHEMA=DATABASE() AND PRIVILEGE_TYPE IN ('EXECUTE','ALTER ROUTINE')"
        )
    };
    let grants = db
        .exec(&permissions, 1000)
        .map(|d| d.rows)
        .unwrap_or_default();
    let direct = if d == My {
        db.exec(&format!("SELECT User,Host,Proc_priv FROM mysql.procs_priv WHERE Db=DATABASE() AND Routine_name={lit} AND Routine_type='{}'",ty.to_uppercase()),1000).ok().map(|r|r.rows)
    } else {
        None
    };
    Ok(
        json!({"success":true,"parameters":params.rows,"definition":definition,"call":call,"grants":grants,"specific":specific.rows[0][0],"identity":identity,"direct":direct}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "需要独立的本地临时 MySQL 套接字"]
    fn temporary_mysql_routine() -> Result<()> {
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
        db.command("CREATE DATABASE nexora_routine")?;
        db.command("USE nexora_routine")?;
        db.command("CREATE PROCEDURE p(IN a INT,OUT n INT) BEGIN SET n=a+1; END")?;
        let r = read_routine(
            &state,
            &mut db,
            &json!({"databaseName":"nexora_routine","objectName":"p","type":"procedure"}),
        )?;
        assert_eq!(r["parameters"][0][1], "IN");
        assert_eq!(r["parameters"][1][1], "OUT");
        assert!(text(&r, "definition").contains("SET n=a+1"));
        assert!(text(&r, "call").contains(":arg1"));
        assert!(text(&r, "call").contains("@nexora_out2"));
        db.command("CREATE TABLE dates (id INT PRIMARY KEY, d DATETIME)")?;
        db.command("INSERT INTO dates VALUES (1,'2026-12-17 12:30:01')")?;
        assert_eq!(
            db.exec("SELECT d FROM dates", 1)?.rows[0][0],
            "2026-12-17 12:30:01"
        );
        Ok(())
    }
}
