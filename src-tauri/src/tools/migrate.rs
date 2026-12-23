use super::*;
use engine::Dialect::*;
use std::collections::{BTreeMap, HashSet};
use structure::fingerprint;
use transfer::rows;

fn location(base: &Value, pair: &Value, k: &str) -> Result<Value> {
    let mut v = base.clone();
    v["tableName"] = json!(required(pair, k)?);
    Ok(v)
}
fn mapped_type(c: &mut Value, source: Dialect, d: Dialect) -> Result<()> {
    let raw = rows::column_type(c);
    let unsigned = source == My && raw.split_whitespace().any(|s| s == "UNSIGNED");
    let mut ty = text(c, "type");
    if unsigned {
        ty = ty.split_whitespace().next().unwrap_or(ty);
    }
    let large_integer = (unsigned && ty == "BIGINT") || (source == My && raw == "BIT(64)");
    let next = match ty {
        "BIGINT" | "BIT" if large_integer => {
            if d == Lite {
                "TEXT"
            } else {
                "DECIMAL"
            }
        }
        "INT" | "INTEGER" if unsigned => "BIGINT",
        "BIT" if source == My => {
            if d == Lite {
                "INTEGER"
            } else {
                "BIGINT"
            }
        }
        "BIT" | "BIT VARYING" => "TEXT",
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
        "TIME" | "TIME WITHOUT TIME ZONE" => "TIME",
        "TIMESTAMPTZ" | "TIMETZ" | "TIME WITH TIME ZONE" => "TEXT",
        "TIMESTAMP" | "DATETIME" => {
            if d == My {
                "DATETIME"
            } else {
                "TIMESTAMP"
            }
        }
        "CHAR" | "VARCHAR" if !text(c, "length").is_empty() => ty,
        "VARCHAR" | "TEXT" | "CHAR" | "CLOB" | "TINYTEXT" | "LONGTEXT" | "MEDIUMTEXT" | "JSON"
        | "JSONB" | "UUID" | "ENUM" | "SET" => {
            if d == My {
                "LONGTEXT"
            } else {
                "TEXT"
            }
        }
        "DECIMAL" | "NUMERIC" if d == Lite || (d == My && text(c, "length").is_empty()) => "TEXT",
        "DECIMAL" | "NUMERIC" => "DECIMAL",
        "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BLOB" | "BYTEA" | "BINARY" | "VARBINARY" => {
            if d == Pg {
                "BYTEA"
            } else if d == My {
                "LONGBLOB"
            } else {
                "BLOB"
            }
        }
        _ => bail!("无法自动转换类型 {ty}，请先建立目标表"),
    };
    let mapped = next.to_owned();
    let next = mapped.as_str();
    c["type"] = json!(next);
    if large_integer && d == Pg {
        c["length"] = json!("20");
        c["decimals"] = json!("0");
    }
    if c["autoIncrement"] == true {
        c["autoIncrement"] = json!(match d {
            Lite => next == "INTEGER" && c["primaryKey"] == true,
            My => matches!(next, "INTEGER" | "BIGINT") && c["primaryKey"] == true,
            Pg => matches!(next, "INTEGER" | "BIGINT"),
        });
    }
    if d == Lite {
        c["comment"] = json!("");
    }
    Ok(())
}
fn target_stamp(table: &Value) -> String {
    fingerprint(&json!([table["columns"], table["engine"], table["isView"]]))
}
fn source_stamp(fields: &[Value]) -> String {
    let shape = fields
        .iter()
        .map(|c| {
            json!([
                c["name"],
                rows::column_type(c),
                c["generated"] == true,
                c["primary"] == true || c["primaryKey"] == true,
                c["auto"] == true || c["autoIncrement"] == true
            ])
        })
        .collect::<Vec<_>>();
    fingerprint(&Value::Array(shape))
}

fn check_target_name(requested: &str, actual: Option<&str>, case_mode: i64) -> Result<()> {
    if let Some(name) = actual {
        ensure!(
            name == requested,
            "目标表名不一致：指定 {requested}，实际为 {name}。请明确选择目标表"
        );
    } else if case_mode == 1 && requested != requested.to_lowercase() {
        bail!(
            "目标 MySQL lower_case_table_names=1，无法保留表名 {requested}，将保存为 {}。请更换目标库或明确指定小写目标表名",
            requested.to_lowercase()
        );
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

// 预览只使用本次任务的连接和元数据，不跨任务缓存结构。
fn names_sql<'a>(d: Dialect, names: impl Iterator<Item = &'a Value>) -> Result<String> {
    names
        .map(|v| d.lit(v))
        .collect::<Result<Vec<_>>>()
        .map(|v| v.join(","))
}

fn dependencies(db: &mut Db, loc: &Value, names: &str) -> Result<BTreeMap<String, Vec<Value>>> {
    let sql = match db.kind() {
        Lite => format!(
            "SELECT DISTINCT t.name, f.[table] FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f WHERE t.type='table' AND t.name IN ({names})"
        ),
        My => format!(
            "SELECT DISTINCT table_name,referenced_table_name FROM information_schema.key_column_usage WHERE table_schema=DATABASE() AND table_name IN ({names}) AND referenced_table_name IS NOT NULL"
        ),
        Pg => format!(
            "SELECT DISTINCT t.relname,r.relname FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_namespace s ON s.oid=t.relnamespace JOIN pg_class r ON r.oid=k.confrelid WHERE k.contype='f' AND s.nspname={} AND t.relname IN ({names})",
            Pg.lit(&json!(loc["schemaName"].as_str().unwrap_or("public")))?
        ),
    };
    let data = db.exec(&sql, 200000)?;
    ensure!(!data.truncated, "外键依赖过多，请分批检查");
    let mut map = BTreeMap::<String, Vec<Value>>::new();
    for row in data.rows {
        map.entry(row[0].as_str().context("无效表名")?.to_owned())
            .or_default()
            .push(row[1].clone());
    }
    Ok(map)
}

fn prepare(
    i: &Value,
    pair: &Value,
    dialect: Dialect,
    d: Dialect,
    source: Value,
    existing: Option<Value>,
    mut dependencies: Vec<Value>,
) -> Result<Value> {
    let a = location(&i["source"], pair, "source")?;
    let b = location(&i["target"], pair, "target")?;
    d.new_table_name(&b, "tableName")?;
    let generated = array(&source["design"], "columns")
        .iter()
        .filter(|c| c["generated"] == true)
        .map(|c| text(c, "name"))
        .collect::<Vec<_>>();
    let mut warnings = Vec::new();
    let mut draft = Value::Null;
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
        draft = source["design"].clone();
        draft["tableName"] = b["tableName"].clone();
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
        let primary_count = array(&draft, "columns")
            .iter()
            .filter(|c| c["primaryKey"] == true)
            .count();
        for c in draft["columns"].as_array_mut().context("没有源字段")? {
            if c["generated"] == true {
                c["mode"] = json!("none");
                continue;
            }
            if d != dialect {
                let auto = c["autoIncrement"] == true;
                let name = text(c, "name").to_owned();
                let expression = dialect == My
                    && text(c, "extra").contains("DEFAULT_GENERATED")
                    && c["mode"] == "text";
                let supported = !expression && designer::normalize_default(dialect, c).is_ok();
                mapped_type(c, dialect, d)?;
                if d == Lite && primary_count != 1 {
                    c["autoIncrement"] = json!(false);
                }
                if auto && c["autoIncrement"] != true {
                    warnings.push(format!("{name} 无法保留自增属性"));
                }
                if !supported
                    || (d == Lite && text(c, "mode").contains('('))
                    || (c["mode"] == "text"
                        && matches!(text(c, "type"), "BYTEA" | "BLOB" | "LONGBLOB"))
                {
                    c["mode"] = json!("none");
                    warnings.push(format!("{name} 的默认表达式无法自动转换"));
                }
            } else if d != My {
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
    if existing.is_none() {
        dependencies = array(&draft, "foreignKeys")
            .iter()
            .map(|f| f["referencedTable"].clone())
            .collect();
    }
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
    let source_fields = fields
        .iter()
        .map(|c| (text(c, "name"), c))
        .collect::<HashMap<_, _>>();
    let writable = array(dest, "columns")
        .iter()
        .filter(|c| c["generated"] != true)
        .map(|c| text(c, "name"))
        .collect::<HashSet<_>>();
    let mut seen = HashSet::new();
    let mut cols = vec![];
    for m in &mapping {
        let old = required(m, "source")?;
        let new = required(m, "target")?;
        let field = source_fields
            .get(old)
            .with_context(|| format!("源字段 {old} 不存在"))?;
        ensure!(
            matches!(
                text(m, "convert"),
                "" | "trim" | "upper" | "lower" | "date" | "null"
            ),
            "字段 {old} 的转换规则无效"
        );
        cols.push(rows::projection(dialect, field));
        ensure!(
            seen.insert(new) && writable.contains(new),
            "目标字段 {new} 无法写入、重复或不存在"
        );
    }
    if i["content"] != "structure" && i["strategy"] != "update" {
        for c in array(dest, "columns") {
            let name = text(c, "name");
            let required = if existing.is_some() {
                c["nullable"] == false && c["defaultSql"].is_null() && c["auto"] != true
            } else {
                c["notNull"] == true
                    && matches!(text(c, "mode"), "" | "none" | "null")
                    && c["autoIncrement"] != true
            };
            let rowid = d == Lite
                && c["type"] == "INTEGER"
                && (c["primary"] == true || c["primaryKey"] == true)
                && array(dest, "columns")
                    .iter()
                    .filter(|f| f["primary"] == true || f["primaryKey"] == true)
                    .count()
                    == 1;
            ensure!(
                !required || rowid || c["generated"] == true || seen.contains(name),
                "目标字段 {name} 必填且没有默认值，请补充映射"
            );
        }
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
    let keyed = !keys.is_empty() && keys.iter().all(|k| seen.contains(k));
    let staged = matches!(text(i, "strategy"), "update" | "upsert")
        || (existing.is_some() && i["strategy"] == "append" && keyed);
    if existing.is_some() && i["strategy"] == "append" && !keyed && i["content"] != "structure" {
        warnings.push("未映射完整主键，无法排除重复行，请先核对目标数据".to_owned());
    }
    let mut segment = Value::Null;
    if i["segmented"] == true {
        ensure!(
            i["snapshot"] != true
                && matches!(text(i, "strategy"), "append" | "rebuild")
                && i["content"] != "structure"
                && array(i, "pairs").len() == 1
                && filter.is_empty()
                && dialect == d
                && keyed
                && keys.len() == 1,
            "分段续传需要同引擎、单表、无筛选、单列整数主键，并使用重建或追加模式"
        );
        let key = keys[0];
        let pk = source_fields.get(key).context("分段续传需要同名主键")?;
        let index = mapping
            .iter()
            .position(|m| m["source"] == key && m["target"] == key && text(m, "convert").is_empty())
            .context("分段续传不能转换主键")?;
        let int = |c: &Value| {
            matches!(
                rows::column_type(c).split(['(', ' ']).next().unwrap_or(""),
                "INT" | "INTEGER" | "BIGINT" | "SMALLINT" | "MEDIUMINT" | "TINYINT"
            )
        };
        ensure!(
            fields
                .iter()
                .filter(|f| f["primary"] == true || f["primaryKey"] == true)
                .count()
                == 1
                && (pk["primary"] == true || pk["primaryKey"] == true)
                && int(pk)
                && array(dest, "columns")
                    .iter()
                    .any(|c| c["name"] == key && int(c)),
            "分段续传仅支持单列整数主键"
        );
        segment = json!({"column":dialect.ident(key),"index":index,"signature":fingerprint(&json!([a,b,mapping,source_stamp(fields)]))});
    }
    let mut ignored = vec![];
    let mut insert_template = String::new();
    if i["content"] != "structure" {
        let included: HashSet<_> = mapping.iter().map(|m| text(m, "source")).collect();
        ignored = fields
            .iter()
            .filter(|f| f["generated"] != true && !included.contains(text(f, "name")))
            .map(|f| format!("{}.{}", text(&a, "tableName"), text(f, "name")))
            .collect();
        let target = if staged {
            d.ident("合并临时表")
        } else {
            d.table(&b)?
        };
        let names = mapping
            .iter()
            .map(|m| d.ident(text(m, "target")))
            .collect::<Vec<_>>()
            .join(", ");
        let args = (1..=mapping.len())
            .map(|index| {
                if d == Pg {
                    format!("{}{}", '$', index)
                } else {
                    "?".to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join(", ");
        let write_fields = array(dest, "columns")
            .iter()
            .filter(|c| seen.contains(text(c, "name")))
            .collect::<Vec<_>>();
        let override_id = engine::identity_clause(d, &write_fields);
        insert_template = format!("INSERT INTO {target} ({names}){override_id} VALUES ({args})");
    }
    let sql = format!(
        "SELECT {} FROM {}{filter}",
        cols.join(","),
        dialect.table(&a)?
    );
    if dialect != d || i["showTypes"] == true {
        let types = array(dest, "columns")
            .iter()
            .map(|c| {
                let ty = text(c, "type");
                let length = text(c, "length");
                let decimals = text(c, "decimals");
                let display = if existing.is_some() || dialect == d {
                    rows::column_type(c).to_owned()
                } else if !length.is_empty()
                    && matches!(
                        ty,
                        "DECIMAL" | "CHAR" | "VARCHAR" | "TIMESTAMP" | "DATETIME" | "TIME"
                    )
                {
                    if decimals.is_empty() {
                        format!("{ty}({length})")
                    } else {
                        format!("{ty}({length},{decimals})")
                    }
                } else {
                    ty.to_owned()
                };
                (text(c, "name"), display)
            })
            .collect::<HashMap<_, _>>();
        for m in &mut mapping {
            m["sourceType"] = json!(rows::column_type(source_fields[text(m, "source")]));
            m["targetType"] = json!(types[text(m, "target")]);
        }
    }
    Ok(
        json!({"warnings":warnings,"segment":segment,"staged":staged,"depends":dependencies,"source":a,"target":b,"mapping":mapping,"ddl":ddl,"sql":sql,"keys":keys,"strategy":i["strategy"],"content":i["content"],
        "ignored":ignored,"insertTemplate":insert_template,
        "sourceStamp":source_stamp(fields),"targetStamp":target_stamp(dest),"conversion":dialect!=d&&existing.is_none(),"exists":existing.is_some(),"generatedColumns":array(dest,"columns").iter().filter(|c| c["generated"]==true).map(|c|text(c,"name")).collect::<Vec<_>>()}),
    )
}
#[test]
fn mysql_preview_from_catalog_and_native_ddl() -> Result<()> {
    let i = json!({"source":{},"target":{},"content":"both","strategy":"append","indexes":false});
    let pair = json!({"source":"items","target":"copied"});
    let source = json!({"design":{"columns":[{"name":"id","primary":true},{"name":"total","generated":true}]},
        "source":"CREATE TABLE `items` (
 `id` bigint unsigned NOT NULL, `total` int GENERATED ALWAYS AS ((`id` + 1)) STORED, PRIMARY KEY (`id`), KEY `k` (`total`)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"});
    let step = prepare(&i, &pair, My, My, source, None, vec![])?;
    assert_eq!(step["keys"], json!(["id"]));
    assert_eq!(step["mapping"], json!([{"source":"id","target":"id"}]));
    let ddl = step["ddl"][0].as_str().unwrap();
    assert!(
        ddl.contains("CREATE TABLE `copied`")
            && ddl.contains("GENERATED ALWAYS")
            && !ddl.contains("KEY `k`")
    );
    Ok(())
}

pub(super) fn plan(
    state: &Backend,
    i: &Value,
    mut report: impl FnMut(&str, usize, usize) -> Result<()>,
) -> Result<Value> {
    ensure!(
        matches!(
            text(i, "strategy"),
            "rebuild" | "append" | "replace" | "upsert" | "update"
        ),
        "请选择写入方式"
    );
    ensure!(
        matches!(text(i, "content"), "structure" | "data" | "both"),
        "请选择传输内容"
    );
    let rebuild = i["strategy"] == "rebuild";
    ensure!(
        !rebuild || i["content"] == "both",
        "删除并重建目标表仅适用于结构和数据传输"
    );
    const BATCH: usize = 64;
    let pairs = array(i, "pairs");
    ensure!(!pairs.is_empty(), "请选择数据表");
    let (prev, history) = {
        let db = lock(&state.db)?;
        let prev = recovery::parent(&db, i)?;
        let history = if rebuild && prev.is_null() {
            HashSet::new()
        } else {
            recovery::overlaps(&db, i, &prev)?
        };
        (prev, history)
    };
    let candidates = recovery::missing(&prev);
    let mut prior_skipped = array(&prev, "skipped").to_vec();
    let mut missing_only = Vec::new();
    let mut selected = HashSet::new();
    let mut dest = HashSet::new();
    for pair in pairs {
        let source = required(pair, "source")?;
        ensure!(selected.insert(source), "不能重复选择源表");
        if !prev.is_null() {
            ensure!(
                array(&prev, "remaining").contains(&pair["source"])
                    || candidates.iter().any(|s| s == source),
                "该表不属于待处理范围"
            );
            ensure!(
                !array(&prev, "committed").contains(&pair["target"])
                    && (!array(&prev, "skipped").contains(&pair["target"])
                        || candidates.iter().any(|s| s == source)),
                "不能重复写入已处理的目标表"
            );
            ensure!(
                pair["target"] == recovery::target(&prev["config"], source),
                "续传不能更换目标表，请新建任务"
            );
        }
        ensure!(
            dest.insert(required(pair, "target")?.to_lowercase()),
            "多个源表指向同一个目标表"
        );
    }
    let started = std::time::Instant::now();
    let mut list = Vec::with_capacity(pairs.len());
    let (a, b) = (&i["source"], &i["target"]);
    let generation = |loc: &Value| state.pool.generation(id(loc)?);
    let generations = [generation(a)?, generation(b)?];
    report(
        &format!("连接源数据库 · {}", text(&pairs[0], "source")),
        0,
        pairs.len(),
    )?;
    let from = client(state, a)?;
    let endpoint = |handle: &pool::Handle, loc: &Value| -> Result<_> {
        let mut db = lock(handle)?;
        let _watch = watch::Watch::preflight(state, i, loc, &db, started)?;
        Ok((db.kind(), transfer::database_identity(&mut db, loc)?))
    };
    let (dialect, src) = endpoint(&from, a)?;
    report("连接目标数据库", 0, pairs.len())?;
    let to = client(state, b)?;
    let (d, dst) = endpoint(&to, b)?;
    if src == dst && !(d == Lite && src[1] == "" && !Arc::ptr_eq(&from, &to)) {
        let origins = pairs
            .iter()
            .map(|p| transfer::table_identity(&src, dialect, text(p, "source")))
            .collect::<HashSet<_>>();
        for pair in pairs {
            let target = transfer::table_identity(&dst, d, text(pair, "target"));
            ensure!(
                target != transfer::table_identity(&src, dialect, text(pair, "source")),
                "拒绝向源表自身传输"
            );
            ensure!(
                !origins.contains(&target),
                "传输的目标同时是另一项的源表，请拆分为独立任务"
            );
        }
    }
    if i["snapshot"] == true {
        ensure!(
            i["segmented"] != true && !(dialect == Lite && src == dst),
            "同一 SQLite 文件或分段提交不支持跨表快照"
        );
    }
    let mut before_drop: HashMap<String, Vec<Value>> = HashMap::new();
    let mut mysql_case = None;
    for chunk in pairs.chunks(BATCH) {
        report(
            &format!(
                "核对目标表及外键 · {}–{}",
                list.len() + 1,
                list.len() + chunk.len()
            ),
            list.len(),
            pairs.len(),
        )?;
        // 源端和目标端可能共用同一个 SQLite 句柄，分开加锁。
        let (mut targets, mut parents) = {
            let mut db = lock(&to)?;
            let _watch = watch::Watch::preflight(state, i, b, &db, started)?;
            let names = names_sql(d, chunk.iter().map(|p| &p["target"]))?;
            let tables = catalog::selected_fields(&mut db, b, &names)?;
            for pair in chunk {
                let name = text(pair, "target");
                if d == My && !tables.contains_key(name) {
                    // MySQL 的元数据比较规则可能忽略大小写，禁止把不同大小写的表误判为新表。
                    if let Some(actual) = tables
                        .keys()
                        .find(|key| key.to_lowercase() == name.to_lowercase())
                    {
                        check_target_name(name, Some(actual), 0)?;
                    }
                    if name.chars().any(char::is_uppercase) && mysql_case.is_none() {
                        mysql_case = Some(db.exec("SELECT @@lower_case_table_names", 1)?.count()?);
                    }
                    check_target_name(name, None, mysql_case.unwrap_or(0))?;
                }
            }
            let parents = if tables.is_empty() {
                BTreeMap::new()
            } else {
                dependencies(&mut db, b, &names)?
            };
            (tables, parents)
        };
        report(
            &format!(
                "读取源表字段 · {}–{}",
                list.len() + 1,
                list.len() + chunk.len()
            ),
            list.len(),
            pairs.len(),
        )?;
        let mut db = lock(&from)?;
        let _watch = watch::Watch::preflight(state, i, a, &db, started)?;
        // 同引擎且不复制外键时，MySQL 原生 DDL 已包含索引和列选项。
        let native_mysql = dialect == My && d == My && i["foreignKeys"] != true;
        let names = names_sql(
            dialect,
            chunk
                .iter()
                .filter(|p| native_mysql || targets.contains_key(text(p, "target")))
                .map(|p| &p["source"]),
        )?;
        let sources = if names.is_empty() {
            BTreeMap::new()
        } else {
            catalog::selected_fields(&mut db, a, &names)?
        };
        for pair in chunk {
            let name = text(pair, "source");
            let target = text(pair, "target");
            if let Some(timeout) = i["timeout"].as_u64().filter(|t| *t > 0) {
                ensure!(started.elapsed().as_secs() < timeout, "预检查超时");
            }
            report(&format!("检查字段映射 · {name}"), list.len(), pairs.len())?;
            let existing = targets.remove(target);
            // 旧版可能在创建目标表前跳过空表。续传时只补上仍不存在的目标表。
            if candidates.iter().any(|n| n == name) {
                if existing.is_some() && !rebuild {
                    if !prior_skipped.contains(&pair["target"]) {
                        prior_skipped.push(pair["target"].clone());
                    }
                    continue;
                }
                missing_only.push(name);
                prior_skipped.retain(|t| t != target);
            }
            // 重建只读取旧表的身份和结构指纹。映射、索引和建表语句均从源端生成。
            let old = if rebuild && prev["checkpoint"].is_null() {
                existing.as_ref()
            } else {
                None
            };
            let drop_plan = if let Some(t) = old {
                ensure!(
                    t["isView"] != true && text(t, "name") == target,
                    "拒绝删除视图或名称与计划不符的对象 {target}"
                );
                let table = d.table(&location(b, pair, "target")?)?;
                Some((format!("DROP TABLE {table}"), target_stamp(t)))
            } else {
                None
            };
            if drop_plan.is_some() {
                for parent in parents
                    .get(target)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    if parent != target {
                        before_drop
                            .entry(parent.to_owned())
                            .or_default()
                            .push(json!(target));
                    }
                }
            }
            let existing = if drop_plan.is_some() { None } else { existing };
            let mut step = (|| -> Result<Value> {
                ensure!(
                    existing.is_some() || i["content"] != "data",
                    "仅数据模式需要已有目标表"
                );
                let source = if existing.is_some() || native_mysql {
                    let table = sources.get(name).context("未找到源表或视图")?;
                    let mut source = json!({"design":{"columns":table["columns"]}});
                    if existing.is_none() {
                        let qualified = My.table(&location(a, pair, "source")?)?;
                        source["source"] = db
                            .exec(&format!("SHOW CREATE TABLE {qualified}"), 1)?
                            .rows
                            .first()
                            .context("无法读取源表定义")?[1]
                            .clone();
                    }
                    source
                } else {
                    designer::inspect(&mut db, &location(a, pair, "source")?)?
                };
                prepare(
                    i,
                    pair,
                    dialect,
                    d,
                    source,
                    existing,
                    parents.remove(target).unwrap_or_default(),
                )
            })()
            .with_context(|| format!("表 {name} 预检查失败"))?;
            if let Some((drop_sql, stamp)) = drop_plan {
                ensure!(
                    !array(&step, "ddl").is_empty(),
                    "没有可用的建表语句，拒绝删除 {target}"
                );
                step["dropSql"] = json!(drop_sql);
                step["oldStamp"] = json!(stamp);
            }
            if !rebuild && step["exists"] == true && history.contains(target) {
                step["warnings"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!("历史任务已提交过该目标表，请核对已有数据"));
            }
            if !prev["checkpoint"].is_null() {
                step["staged"] = json!(true);
                step["strategy"] = json!("append");
                ensure!(
                    step["exists"] == true
                        && !step["segment"].is_null()
                        && step["segment"]["signature"] == prev["checkpoint"]["signature"]
                        && step["targetStamp"] == prev["checkpoint"]["targetStamp"],
                    "分段续传的目标结构、主键或字段映射已变化，无法沿用原断点"
                );
            }
            list.push(step);
        }
    }
    ensure!(!list.is_empty(), "待补建的目标表均已存在，无需重复传输");
    // 旧外键需要先重建子表。新外键需要先建父表，冲突时在任何 DROP 前终止。
    for step in &mut list {
        if step["dropSql"].is_string()
            && let Some(children) = before_drop.remove(text(&step["target"], "tableName"))
        {
            step["depends"]
                .as_array_mut()
                .context("缺少表依赖")?
                .extend(children);
        }
    }
    let list = native::dependency_order(list)?;
    if let Some(timeout) = i["timeout"].as_u64().filter(|t| *t > 0) {
        ensure!(started.elapsed().as_secs() < timeout, "预检查超时");
    }
    report("表检查完成，正在生成计划", list.len(), pairs.len())?;
    // 只执行后台生成的计划，客户端只需传回随机标识。
    ensure!(
        generations == [generation(a)?, generation(b)?],
        "连接已变更，请重新检查"
    );
    let mut deferred = array(&prev, "remaining")
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| !selected.contains(s))
        .collect::<Vec<_>>();
    for name in &candidates {
        if !selected.contains(name.as_str()) {
            missing_only.push(name);
            if !deferred.contains(&name.as_str()) {
                deferred.push(name);
            }
            prior_skipped.retain(|t| t != recovery::target(&prev["config"], name));
        }
    }
    let pending = list
        .iter()
        .map(|step| text(&step["source"], "tableName"))
        .chain(deferred.iter().copied())
        .collect::<Vec<_>>();
    let preview = json!({
        "mysqlTarget":d==My,"source":a,"target":b,"resumeId":i["resumeId"],
        "pending":pending,"priorSkipped":prior_skipped,"deferred":deferred,"missingOnly":missing_only,
        "snapshot":i["snapshot"]==true,"conflicts":i["conflicts"],
        "success":true,"planId":uuid::Uuid::new_v4().to_string(),"steps":list,
        "generations":generations,"cacheSource":d == Lite && src == dst
    });
    let cached = Arc::new(preview.clone());
    let mut plans = lock(&state.transfer_plans)?;
    if plans.len() >= 32 {
        plans.pop_front();
    }
    plans.push_back(cached);
    Ok(preview)
}

enum TableResult {
    Committed(usize),
    EmptySource,
}

#[derive(Default)]
struct Page {
    read: usize,
    cursor: Option<i128>,
    stamp: String,
}

fn metrics(job: &Job, read: usize, written: usize) {
    if let Some(sender) = &job.events {
        let _ = sender.send(json!({"readRows":read,"writtenRows":written}));
    }
}

fn write(
    job: &Job,
    preview: &Value,
    step: &Value,
    batch: usize,
    created: &mut bool,
    pause: bool,
    snapshot: Option<&mut Db>,
    page: &mut Page,
) -> Result<TableResult> {
    let from = if snapshot.is_none() {
        Some(client(job.state, &step["source"])?)
    } else {
        None
    };
    let to = client(job.state, &step["target"])?;
    let mut endpoints = [(0, 0); 2];
    for (index, side) in ["source", "target"].iter().enumerate() {
        let connection = id(&step[*side])?;
        let generation = job.state.pool.generation(connection)?;
        endpoints[index] = (connection, generation);
        ensure!(
            generation
                == preview["generations"][index]
                    .as_u64()
                    .context("缺少连接版本")?,
            "连接已更改，请返回配置并重新检查"
        );
    }
    let exec = migration_sql::Execution::new(job, pause, endpoints);
    let name = required(&step["target"], "tableName")?;
    job.check()?;
    // 同一 SQLite 文件可能由两个连接打开。先读完并释放读锁，再进入目标事务。
    let cache = (step["dropSql"].is_string() && preview["mysqlTarget"] == true)
        || from.as_ref().is_some_and(|f| Arc::ptr_eq(f, &to))
        || preview["cacheSource"] == true;
    let mut owned = from.as_ref().map(|f| lock(f)).transpose()?;
    let mut snapshot = snapshot;
    let reader = snapshot
        .as_deref_mut()
        .or_else(|| owned.as_deref_mut())
        .context("缺少源连接")?;
    let source_watch = job.watch(&step["source"], reader)?;
    let source_kind = reader.kind();
    let src = catalog::table(reader, &step["source"]).context("读取源表结构失败")?;
    if preview["snapshot"] == true && source_kind == My {
        ensure!(
            text(&src, "engine").eq_ignore_ascii_case("InnoDB"),
            "一致性快照只支持 InnoDB 源表"
        );
    }
    let fields = array(&src, "columns");
    ensure!(
        source_stamp(fields) == step["sourceStamp"],
        "源表结构已变化，请重新检查字段映射"
    );
    let columns = fields
        .iter()
        .map(|f| (text(f, "name"), rows::column_type(f)))
        .collect::<HashMap<_, _>>();
    let mapping = array(step, "mapping");
    let source_types = mapping
        .iter()
        .map(|m| {
            columns
                .get(text(m, "source"))
                .copied()
                .context("源字段已变化")
        })
        .collect::<Result<Vec<_>>>()?;
    // 同库缓存也要走完目标表建表流程。空结果只影响数据写入。
    let cached = if cache && step["content"] != "structure" {
        job.progress(&format!("正在读取源表 · {name}"), 0, 0, false)?;
        Some(exec.cache(reader, step, batch, preview["snapshot"] == true)?)
    } else {
        None
    };
    let _source_watch = if cache || step["content"] == "structure" {
        drop(source_watch);
        None
    } else {
        Some(source_watch)
    };
    // 缓存模式必须释放 SQLite 源连接的互斥锁。
    if cache {
        drop(owned.take());
    }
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
    let create = |db: &mut Db, mut created: Option<&mut bool>| -> Result<()> {
        if let Some(sql) = step["dropSql"].as_str() {
            job.check()?;
            exec.check_connections()?;
            let old =
                catalog::table(db, &step["target"]).context("原目标表已不存在，请重新检查")?;
            check_target_name(name, Some(text(&old, "name")), 0)?;
            ensure!(
                old["isView"] != true && target_stamp(&old) == step["oldStamp"],
                "目标表 {name} 在预览后已变化，未删除，请重新检查"
            );
            // 不使用 CASCADE，不关闭外键检查。SQLite DROP 可能隐式触发关联删除。
            rows::check_drop(db, &step["target"])?;
            job.check()?;
            job.progress(&format!("正在删除旧目标表 · {name}"), 0, total, false)?;
            exec.show("target", sql);
            db.command(sql)
                .with_context(|| format!("删除旧目标表 {name} 失败"))?;
            if d == My {
                job.progress(
                    &format!("旧表 {name} 已删除，正在按源表结构重新建表"),
                    0,
                    total,
                    true,
                )?;
            }
        }
        for (index, sql) in array(step, "ddl").iter().enumerate() {
            job.check()?;
            let sql = sql.as_str().context("建表语句缺失")?;
            let prefix = if index == 0 {
                format!("CREATE TABLE {table}")
            } else if sql.starts_with("COMMENT ON ") {
                sql.split_once(" IS ")
                    .context("无效的注释语句")?
                    .0
                    .to_owned()
            } else {
                sql.split_once(&format!(" ON {table} ("))
                    .map(|(head, _)| format!("{head} ON {table}"))
                    .context("无效的索引语句")?
            };
            let label = format!("目标表 {name} · 第 {} 条结构语句", index + 1);
            exec.command(db, sql, &prefix, &label, created.as_deref_mut())
                .with_context(|| format!("{label}失败"))?;
        }
        Ok(())
    };
    if d == My && step["exists"] != true {
        let creation = create(&mut db, Some(created));
        if step["dropSql"].is_string() && creation.is_err() {
            creation.context("MySQL 删除和建表各自生效，请核对目标表后重新检查")?;
        } else {
            creation?;
        }
        job.progress(
            &format!("目标表 {name} 已创建，数据回滚不会撤销建表"),
            0,
            total,
            true,
        )?;
    }
    let result = transfer::observed_transaction(
        &mut db,
        |sql| exec.transaction(sql),
        |db| {
            if d != My {
                create(db, None)?
            }
            let meta = catalog::table(db, &step["target"])?;
            check_target_name(name, Some(text(&meta, "name")), 0)?;
            if step["content"] == "structure" {
                job.check()?;
                return Ok(TableResult::Committed(0));
            }
            ensure!(
                step["exists"] != true || target_stamp(&meta) == step["targetStamp"],
                "传输期间目标表结构已变化，请重新检查"
            );
            ensure!(
                meta["isView"] != true
                    && (d != My || text(&meta, "engine").eq_ignore_ascii_case("innodb")),
                "目标表需支持事务"
            );
            let fields = rows::writable_fields(&meta, &names)?;
            page.stamp = target_stamp(&meta);
            let strategy = text(step, "strategy");
            let clear = strategy == "replace" && step["exists"] == true;
            let merge = step["staged"] == true;
            let mut baseline = 0;

            let mut cursor = None;
            let stage = d.ident(&format!("nx_{}", uuid::Uuid::new_v4().simple()));
            let dest = if merge { &stage } else { &table };
            let cols = names.iter().map(|c| d.ident(c)).collect::<Vec<_>>();
            let key_cols = cols
                .iter()
                .enumerate()
                .filter(|(n, _)| keys.iter().any(|k| k == &names[*n]))
                .map(|(_, v)| v.clone())
                .collect::<Vec<_>>();
            // 先确认源查询实际返回了记录，空表不清空目标，也不创建合并临时表。
            let mut start_writing = |db: &mut Db| -> Result<()> {
                if !merge && !clear && step["exists"] == true {
                    let sql = format!("SELECT COUNT(*) FROM {table}");
                    exec.show("target", &sql);
                    baseline = db.exec(&sql, 1)?.count()? as usize;
                }
                job.check()?;
                job.progress(&format!("正在写入 {name}"), 0, total, false)?;
                rows::prepare_session(db, &fields)?;
                if clear {
                    rows::check_replace(db, &step["target"])?;
                    let sql = format!("DELETE FROM {table}");
                    exec.command(db, &sql, &sql, "清空目标表", None)
                        .context("清空目标表 DELETE 失败")?;
                }
                if !merge {
                    return Ok(());
                }
                let sql = format!(
                    "CREATE TEMPORARY TABLE {stage} AS SELECT {} FROM {table} WHERE 1=0",
                    cols.join(",")
                );
                exec.command(
                    db,
                    &sql,
                    &format!("CREATE TEMPORARY TABLE {stage} AS SELECT"),
                    "创建合并临时表",
                    None,
                )?;
                if d != My {
                    let prefix = format!(
                        "CREATE UNIQUE INDEX {} ON {stage}",
                        d.ident(&format!("nk_{}", uuid::Uuid::new_v4().simple()))
                    );
                    let sql = format!("{prefix} ({})", key_cols.join(","));
                    exec.command(db, &sql, &prefix, "创建合并临时表索引", None)?;
                }
                Ok(())
            };
            let insert = |db: &mut Db, values: &[Vec<Value>], first| {
                exec.insert(db, dest, &names, &fields, values, first)
            };
            let mut pending = rows::Batch::new(dest, &names, &fields, batch);
            pending.writer = Some(&insert);
            if cached.is_none() {
                job.progress(
                    &format!("正在读取源表 · {}", text(&step["source"], "tableName")),
                    0,
                    total,
                    false,
                )?;
            }
            let mut read = 0usize;
            let mut last_report = std::time::Instant::now();
            let mut consume = |row: &Value| -> Result<()> {
                job.check()?;
                let row = row.as_array().context("记录格式错误")?;
                let line = read + 1;
                ensure!(
                    row.len() == mapping.len(),
                    "源结果第 {line} 行与字段映射数量不符"
                );
                let values = row
                    .iter()
                    .enumerate()
                    .map(|(n, v)| {
                        let m = &mapping[n];
                        let convert = |v: &Value| -> Result<Value> {
                            let value = rows::convert(
                                v,
                                source_kind,
                                source_types[n],
                                d,
                                fields[n],
                                text(m, "convert"),
                            )
                            .with_context(|| {
                                format!(
                                    "源结果第 {line} 行，字段 {} → {name}.{} 转换失败",
                                    text(m, "source"),
                                    names[n]
                                )
                            })?;
                            ensure!(
                                !value.is_null() || !(merge && keys.iter().any(|k| k == &names[n])),
                                "源结果第 {line} 行主键 {} 不能为空",
                                names[n]
                            );
                            Ok(value)
                        };
                        convert(v).or_else(|e| exec.correct(v, e, convert))
                    })
                    .collect::<Result<Vec<_>>>()?;
                if let Some(idx) = step["segment"]["index"].as_u64() {
                    let v = &values[idx as usize];
                    let key = v
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| v.to_string())
                        .parse::<i128>()
                        .context("分段主键必须是整数")?;
                    ensure!(
                        cursor.is_none_or(|prior| key > prior),
                        "源主键未严格递增，停止分段写入"
                    );
                    cursor = Some(key);
                }
                if read == 0 {
                    start_writing(db)?;
                }
                pending.push(db, values)?;
                read = line;
                if last_report.elapsed().as_millis() >= 150 {
                    metrics(job, read, pending.written());
                    job.progress(&format!("正在写入 {name}"), read, total, false)?;
                    last_report = std::time::Instant::now();
                }
                Ok(())
            };
            if let Some(data) = cached {
                data.each(&mut consume)?;
            } else {
                let reader = snapshot
                    .or_else(|| owned.as_deref_mut())
                    .context("源端不可用")?;
                exec.visit(
                    reader,
                    step,
                    batch,
                    preview["snapshot"] == true,
                    &mut consume,
                )
                .with_context(|| {
                    format!(
                        "从 {} 读取并写入 {name} 时失败",
                        text(&step["source"], "tableName")
                    )
                })?;
            }
            job.check()?;
            // 正常提交建表事务。只有实际读取为零才跳过，更新匹配零行仍算执行成功。
            if read == 0 {
                return Ok(TableResult::EmptySource);
            }
            let mut count = read;
            pending.flush(db)?;
            page.cursor = cursor;
            page.read = read;
            metrics(job, read, pending.written());
            if merge {
                job.progress(&format!("正在合并主键 · {name}"), read, total, false)?;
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
                    let sql = format!(
                        "SELECT 1 FROM {stage} GROUP BY {} HAVING COUNT(*)>1 LIMIT 1",
                        key_cols.join(",")
                    );
                    exec.show("target", &sql);
                    ensure!(db.exec(&sql, 1)?.rows.is_empty(), "源记录映射后主键重复");
                }
                let matching =
                    format!("SELECT COUNT(*) FROM {table} t JOIN {stage} s ON {condition}");
                exec.show("target", &matching);
                let matched = db.exec(&matching, 1)?.count()? as usize;
                ensure!(matched <= read, "临时表主键匹配数量异常");
                let mut policy = text(preview, "conflicts").to_owned();
                if strategy == "append"
                    && matched > 0
                    && !matches!(policy.as_str(), "skip" | "update")
                {
                    policy = exec.conflict(name, matched)?;
                }
                let update = strategy != "append" || policy == "update";
                if strategy == "update" {
                    count = matched;
                }
                if strategy == "append" && matched > 0 {
                    if policy == "skip" {
                        count = read - matched;
                    }
                    let action = if update { "更新" } else { "跳过" };
                    job.progress(
                        &format!("{name} 主键冲突 · {action} {matched} 行"),
                        read,
                        total,
                        true,
                    )?;
                }
                if update && !sets.is_empty() {
                    let sql = if d == My {
                        format!("UPDATE {table} t JOIN {stage} s ON {condition} SET {sets}")
                    } else {
                        format!(
                            "UPDATE {table} AS t SET {sets} FROM {stage} AS s WHERE {condition}"
                        )
                    };
                    let prefix = if d == My {
                        format!("UPDATE {table} t JOIN {stage} s ON {condition} SET")
                    } else {
                        format!("UPDATE {table} AS t SET")
                    };
                    exec.command(db, &sql, &prefix, "合并匹配记录 UPDATE", None)?;
                }
                job.check()?;
                if strategy != "update" && matched < read {
                    let override_id = engine::identity_clause(d, &fields);
                    let prefix = format!("INSERT INTO {table}");
                    let sql = format!(
                        "{prefix} ({}){override_id} SELECT {} FROM {stage} s WHERE NOT EXISTS (SELECT 1 FROM {table} t WHERE {condition})",
                        cols.join(","),
                        cols.join(",")
                    );
                    let inserted =
                        exec.command(db, &sql, &prefix, "合并新增记录 INSERT SELECT", None)?;
                    ensure!(
                        inserted as usize == read - matched,
                        "合并新增行数不符，应新增 {} 行，实际 {inserted} 行",
                        read - matched
                    );
                }
                exec.show("target", &matching);
                let covered = db.exec(&matching, 1)?.count()? as usize;
                let expected = if strategy == "update" { matched } else { read };
                ensure!(
                    covered == expected,
                    "目标主键校验失败，应匹配 {expected} 行，实际 {covered} 行"
                );
                if update && matched > 0 && !sets.is_empty() {
                    let diff = cols
                        .iter()
                        .filter(|c| !key_cols.contains(c))
                        .map(|c| match d {
                            My => format!("NOT (t.{c} <=> s.{c})"),
                            Lite => format!("t.{c} IS NOT s.{c}"),
                            Pg => format!("t.{c}::text IS DISTINCT FROM s.{c}::text"),
                        })
                        .collect::<Vec<_>>()
                        .join(" OR ");
                    let check = format!(
                        "SELECT 1 FROM {table} t JOIN {stage} s ON {condition} WHERE {diff} LIMIT 1"
                    );
                    exec.show("target", &check);
                    ensure!(
                        db.exec(&check, 1)?.rows.is_empty(),
                        "目标表 {name} 合并后字段校验不一致"
                    );
                }
                let drop_sql = format!(
                    "DROP {}TABLE {stage}",
                    if d == My { "TEMPORARY " } else { "" }
                );
                exec.show("target", &drop_sql);
                db.command(&drop_sql)?;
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
                    let lock_sql = format!("LOCK TABLE {table} IN SHARE ROW EXCLUSIVE MODE");
                    exec.show("target", &lock_sql);
                    db.command(&lock_sql)?;
                    let sql = format!(
                        "SELECT setval(seq,hi,true) FROM (SELECT {seq} seq,MAX({})::bigint hi FROM {table}) v WHERE seq IS NOT NULL AND hi>0 AND (pg_sequence_last_value(seq) IS NULL OR pg_sequence_last_value(seq)<hi)",
                        Pg.ident(text(col, "name"))
                    );
                    exec.show("target", &sql);
                    db.command(&sql)?;
                }
            }
            job.progress(&format!("校验写入结果 · {name}"), read, total, false)?;
            if !merge {
                let sql = format!("SELECT COUNT(*) FROM {table}");
                exec.show("target", &sql);
                let after = db.exec(&sql, 1)?.count()? as usize;
                ensure!(
                    after == baseline + read,
                    "目标表 {name} 行数校验失败，预期 {} 行，实际 {after} 行",
                    baseline + read
                );
            }
            if d == Lite {
                let sql = format!("PRAGMA foreign_key_check({table})");
                exec.show("target", &sql);
                ensure!(
                    db.exec(&sql, 1)?.rows.is_empty(),
                    "目标表 {name} 外键检查失败"
                );
            }
            job.check()?;
            Ok(TableResult::Committed(count))
        },
    );
    if d == My && step["exists"] != true {
        result
            .with_context(|| format!("目标表 {name} 已创建，当前表数据未完成，请重新检查传输计划"))
    } else {
        result
    }
}

struct Snapshot<'a>(MutexGuard<'a, Db>);
impl Drop for Snapshot<'_> {
    fn drop(&mut self) {
        let _ = self.0.command("ROLLBACK");
    }
}
fn open_snapshot(handle: &pool::Handle) -> Result<Snapshot<'_>> {
    let mut db = lock(handle)?;
    match db.kind() {
        My => {
            db.command("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")?;
            db.command("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")?;
        }
        Pg => db.command("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")?,
        Lite => db.command("BEGIN")?,
    }
    Ok(Snapshot(db))
}

fn pause_between(job: &Job) -> Result<()> {
    job.check()?;
    let requested = lock(&job.state.transfer_pauses)?
        .get(&job.key)
        .is_some_and(|v| v.swap(false, Ordering::AcqRel));
    if requested && job.events.is_some() {
        job.ask(
            "paused",
            json!({"message":"已暂停，当前没有未提交的目标写入","pauseRequested":false}),
        )?;
    }
    job.check()
}

fn write_pages(
    job: &Job,
    preview: &Value,
    step: &Value,
    batch: usize,
    created: &mut bool,
    pause: bool,
    snapshot: Option<&mut Db>,
) -> Result<TableResult> {
    if step["segment"].is_null() {
        return write(
            job,
            preview,
            step,
            batch,
            created,
            pause,
            snapshot,
            &mut Page::default(),
        );
    }
    let mut next = step.clone();
    let mut checkpoint = lock(&job.entry)?["checkpoint"].clone();
    let key = required(&step["segment"], "column")?;
    let mut completed = checkpoint["rows"].as_u64().unwrap_or(0) as usize;
    loop {
        pause_between(job)?;
        let filter = if checkpoint.is_null() {
            String::new()
        } else {
            let cursor = required(&checkpoint, "cursor")?.parse::<i128>()?;
            next["targetStamp"] = checkpoint["targetStamp"].clone();
            next["exists"] = json!(true);
            next["dropSql"] = Value::Null;
            next["strategy"] = json!("append");
            next["staged"] = json!(true);
            next["ddl"] = json!([]);
            format!(" WHERE {key}>{cursor}")
        };
        next["sql"] = json!(format!(
            "{}{filter} ORDER BY {key} LIMIT {batch}",
            text(step, "sql")
        ));
        let mut page = Page::default();
        let result = write(job, preview, &next, batch, created, pause, None, &mut page)?;
        match result {
            TableResult::EmptySource if checkpoint.is_null() => {
                return Ok(TableResult::EmptySource);
            }
            TableResult::EmptySource => return Ok(TableResult::Committed(completed)),
            TableResult::Committed(n) => completed += n,
        }
        let cursor = page.cursor.context("缺少分段主键")?.to_string();
        checkpoint = json!({"signature":step["segment"]["signature"],"targetStamp":page.stamp,"cursor":cursor,"rows":completed});
        {
            let mut entry = lock(&job.entry)?;
            entry["checkpoint"] = checkpoint.clone();
            // 仅在目标事务提交成功后移动断点。持久化失败时停止，避免扩大未确认范围。
            save(job.state, "job", &job.key, &entry)
                .context(transfer::Uncertain("分段断点保存"))?;
        }
        *created = false;
        if let Some(sender) = &job.events {
            let _ = sender.send(json!({"segmentRows":completed}));
        }
        job.progress(
            &format!(
                "{} 分段已提交 · 累计 {completed} 行",
                text(&step["target"], "tableName")
            ),
            completed,
            0,
            true,
        )?;
        if page.read < batch {
            return Ok(TableResult::Committed(completed));
        }
    }
}

pub(super) fn run(job: &Job, i: &Value) -> Result<Value> {
    job.check()?;
    ensure!(i["acknowledged"] == true, "请先确认传输计划");
    let plan_id = required(i, "planId")?;
    let preview = {
        let plans = lock(&job.state.transfer_plans)?;
        let plan = plans
            .iter()
            .find(|p| p["planId"] == plan_id)
            .context("计划已执行或已释放，请重新检查")?;
        ensure!(Arc::strong_count(plan) == 1, "该计划正在执行，请勿重复提交");
        plan.clone()
    };
    ensure!(
        i["rebuildConfirmed"] == true
            || !array(&preview, "steps")
                .iter()
                .any(|s| s["dropSql"].is_string()),
        "请先确认删除并重建计划中的旧目标表"
    );
    ensure!(
        i["reviewed"] == true
            || !array(&preview, "steps")
                .iter()
                .any(|s| !array(s, "warnings").is_empty()),
        "请先核对并确认写入和结构风险"
    );
    let handle = if preview["snapshot"] == true {
        Some(client(job.state, &preview["source"])?)
    } else {
        None
    };
    let mut snapshot = handle.as_ref().map(open_snapshot).transpose()?;
    let initial = recovery::claim(job, &preview)?;
    let list = |key: &str| {
        array(&initial, key)
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
    };
    let mut reconfigure = false;
    let mut committed = list("committed");
    let mut skipped = list("skipped");
    let mut missing = list("missingOnly");
    let mut prior_uncertain = initial["uncertain"].as_str();
    let mut failed = vec![];
    let mut uncertain = None;
    let mut created_only = list("createdOnly");
    let mut done = HashSet::new();
    let mut sum = initial["rows"].as_u64().unwrap_or(0) as usize;
    let steps = array(&preview, "steps");
    let remaining = |done: &HashSet<usize>| {
        steps
            .iter()
            .enumerate()
            .filter(|(n, _)| !done.contains(n))
            .map(|(_, step)| text(&step["source"], "tableName"))
            .chain(array(&preview, "deferred").iter().filter_map(Value::as_str))
            .collect::<Vec<_>>()
    };
    let total = committed.len() + skipped.len() + remaining(&done).len();
    let report = |committed: usize, skipped: usize, rows: usize, failed: usize| {
        if let Some(sender) = &job.events {
            let _=sender.send(json!({"overallTotal":total,"committedCount":committed,"skippedCount":skipped,"committedRows":rows,"failedCount":failed}));
        }
    };
    report(committed.len(), skipped.len(), sum, 0);
    let batch = i["batchSize"].as_u64().unwrap_or(1000).clamp(1, 10000) as usize;
    for (index, step) in steps.iter().enumerate() {
        if let Err(err) = pause_between(job) {
            failed.push(err.to_string());
            break;
        }
        let name = text(&step["target"], "tableName");
        let mut created = false;
        {
            let mut entry = lock(&job.entry)?;
            entry["currentTable"] = json!(name);
            if let Err(e) = save(job.state, "job", &job.key, &entry) {
                entry["currentTable"] = Value::Null;
                failed.push(format!(
                    "无法保存传输恢复记录，已在写入 {name} 前停止 · {e:#}"
                ));
                break;
            }
        }
        if let Some(sender) = &job.events {
            let _ = sender.send(json!({"readRows":0,"writtenRows":0,"staged":step["staged"],"segmentRows":initial["checkpoint"]["rows"],"currentTable":name,"sqlPhase":null,"sqlContext":null,"tableIndex":index+1,"tableTotal":steps.len(),"message":format!("准备目标表 · {name}"),"current":0,"total":0}));
        }
        let outcome = loop {
            metrics(job, 0, 0);
            let result = write_pages(
                job,
                &preview,
                step,
                batch,
                &mut created,
                i["onError"] == "pause",
                snapshot.as_mut().map(|s| &mut *s.0),
            );
            let Err(ref error) = result else { break result };
            if error.is::<transfer::Uncertain>() {
                uncertain = Some(name);
                break result;
            }
            if i["onError"] != "pause" || job.check().is_err() {
                break result;
            }
            if let Some(action) = error.downcast_ref::<migration_sql::Handled>() {
                reconfigure = action.0;
                break result;
            }
            if job.events.is_none() {
                break result;
            }
            let can_retry = !created && step["dropSql"].is_null() && preview["snapshot"] != true;
            let choice = job
                .ask(
                    "table",
                    json!({"canRetry":can_retry,
                "message":format!("{name} 未提交 · {error:#}"),
                "current":index,"total":steps.len(),"unit":"tables"}),
                )
                .ok()
                .map(|v| text(&v, "action").to_owned());
            match choice.as_deref() {
                Some("retry") if can_retry => continue,
                Some("skip") => break result,
                Some("reconfigure" | "retry") => {
                    reconfigure = true;
                    break result;
                }
                _ => {
                    if job.check().is_ok() {
                        job.stop.store(true, Ordering::Release);
                    }
                    break result;
                }
            }
        };
        if outcome.is_ok()
            || created
            || step["dropSql"].is_string()
            || uncertain.is_some()
            || !step["segment"].is_null()
            || !preview["resumeId"].is_null()
        {
            // 计划出现持久化副作用后只能通过重新检查恢复，防止重复追加。
            lock(&job.state.transfer_plans)?.retain(|plan| plan["planId"] != plan_id);
        }
        lock(&job.entry)?["currentTable"] = Value::Null;
        match outcome {
            Ok(completed) => {
                let message = match completed {
                    TableResult::Committed(n) => {
                        sum += n;
                        committed.push(name);
                        if step["dropSql"].is_string() {
                            format!("{name} 已重建并提交 · {n} 行")
                        } else if step["content"] == "structure" {
                            format!("{name} 目标表已创建")
                        } else {
                            format!("{name} 已提交 · {n} 行")
                        }
                    }
                    TableResult::EmptySource => {
                        skipped.push(name);
                        if step["dropSql"].is_string() {
                            format!(
                                "{name} 旧表已删除，目标表已重建，源查询无数据，自动跳过数据传输"
                            )
                        } else if step["exists"] == true {
                            format!(
                                "{name} 目标表已存在，源查询无数据，已自动跳过数据传输，保留原有数据"
                            )
                        } else {
                            format!("{name} 目标表已创建，源查询无数据，已自动跳过数据传输")
                        }
                    }
                };
                done.insert(index);
                created_only.retain(|item| *item != name);
                missing.retain(|item| *item != text(&step["source"], "tableName"));
                if prior_uncertain == Some(name) {
                    prior_uncertain = None;
                }
                report(committed.len(), skipped.len(), sum, failed.len());
                // 与进度日志一起保存，重启后可以只选择尚未提交的源表。
                {
                    let mut entry = lock(&job.entry)?;
                    entry["checkpoint"] = Value::Null;
                    entry["createdOnly"] = json!(created_only);
                    entry["missingOnly"] = json!(missing);
                    entry["uncertain"] = json!(prior_uncertain);
                    entry["committed"] = json!(committed);
                    entry["skipped"] = json!(skipped);
                    entry["remaining"] = json!(remaining(&done));
                    entry["rows"] = json!(sum);
                }
                if let Some(sender) = &job.events {
                    let status = if skipped.last() == Some(&name) {
                        "empty"
                    } else {
                        "committed"
                    };
                    let _ = sender.send(
                        json!({"tableResult":{"table":name,"status":status},"segmentRows":null}),
                    );
                }
                job.progress_in(&message, index + 1, steps.len(), true, "tables")?;
            }
            Err(e) => {
                if uncertain.is_some() {
                    // 随错误进度一起落盘，避免在最终结算前退出时误报为未提交。
                    lock(&job.entry)?["uncertain"] = json!(uncertain);
                } else if created && !created_only.contains(&name) {
                    created_only.push(name);
                    lock(&job.entry)?["createdOnly"] = json!(created_only);
                }
                let message = if let Err(reason) = job.check() {
                    format!("{name} · {reason} · {e:#}")
                } else {
                    format!("{name} 执行失败 · {e:#}")
                };
                failed.push(message.clone());
                report(committed.len(), skipped.len(), sum, failed.len());
                job.progress_in(&message, index + 1, steps.len(), true, "tables")?;
                if uncertain.is_some()
                    || reconfigure
                    || !matches!(text(i, "onError"), "skip" | "pause")
                    || job.check().is_err()
                {
                    break;
                }
            }
        }
    }
    let remaining = remaining(&done);
    let success = remaining.is_empty();
    let uncertain = uncertain.or(prior_uncertain);
    let cancelled = !success && job.stop.load(Ordering::Acquire);
    let status = if success {
        "传输完成"
    } else if cancelled {
        "已取消"
    } else {
        "传输未完成"
    };
    let mut message = format!(
        "{status}，已处理 {}/{} 张表，共 {sum} 行。",
        committed.len() + skipped.len(),
        total
    );
    if !array(&preview, "deferred").is_empty() {
        message.push_str(&format!(
            "另有 {} 张未选择的表保留在待处理列表。",
            array(&preview, "deferred").len()
        ));
    }
    if let Some(n) = lock(&job.entry)?["checkpoint"]["rows"].as_u64() {
        message.push_str(&format!("当前表另有 {n} 行已分段提交，可从断点继续。"));
    }
    if !skipped.is_empty() {
        message.push_str(&format!(
            "{} 张表源查询无数据，已自动跳过数据传输。",
            skipped.len()
        ));
    }
    if let Some(error) = failed.first() {
        message.push_str(error);
    }
    Ok(
        json!({"success":success,"canceled":cancelled,"reconfigure":reconfigure,"partial":!success&&!done.is_empty(),"committed":committed,"skipped":skipped,"remaining":remaining,"uncertain":uncertain,"createdOnly":created_only,"errors":failed,"rows":sum,"message":message}),
    )
}
