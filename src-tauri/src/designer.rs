use crate::*;
use engine::{
    Db,
    Dialect::{self, *},
};
use std::collections::BTreeMap;

fn scope(d: Dialect, i: &Value, table: &str) -> String {
    if d == Pg {
        format!(
            "{}.{}",
            d.ident(i["schemaName"].as_str().unwrap_or("public")),
            d.ident(table)
        )
    } else {
        d.ident(table)
    }
}
fn yes(v: &Value) -> bool {
    v == true || v == 1 || v == "1" || v == "t"
}
// 只输出已知的时间函数和验证过的精度，不能将源库表达式直接拼进目标 DDL。
fn clock_default(d: Dialect, raw: &str) -> Option<String> {
    let upper = raw.trim().to_ascii_uppercase();
    let (name, precision) = match upper.split_once('(') {
        Some((name, args)) => (name.trim_end(), args.strip_suffix(')')?.trim()),
        None => (upper.as_str(), ""),
    };
    let keyword = match name {
        "CURRENT_TIMESTAMP" | "CURRENT_DATE" | "CURRENT_TIME" => name,
        "NOW" if upper.ends_with(')') && d != Lite && (d == My || precision.is_empty()) => {
            "CURRENT_TIMESTAMP"
        }
        _ => return None,
    };
    if precision.is_empty() {
        return Some(keyword.into());
    }
    if d == Lite || keyword == "CURRENT_DATE" || !matches!(precision.as_bytes(), [b'0'..=b'6']) {
        return None;
    }
    Some(format!("{keyword}({precision})"))
}

pub(crate) fn normalize_default(d: Dialect, col: &mut Value) -> Result<()> {
    if col["mode"] != "original" {
        return Ok(());
    }
    let s = text(col, "defaultValue").trim();
    // PostgreSQL 在简单常量后也会显示类型标记。只还原字面量，不复制任意表达式。
    let s = if d == Pg
        && let Some((constant, cast)) = s.rsplit_once("::")
        && matches!(
            cast,
            "character varying"
                | "character"
                | "text"
                | "json"
                | "jsonb"
                | "uuid"
                | "date"
                | "time without time zone"
                | "timestamp without time zone"
                | "timestamp with time zone"
                | "bytea"
        ) {
        constant
    } else {
        s
    };
    if let Some(clock) = clock_default(d, s) {
        col["mode"] = json!(clock);
    } else if s.eq_ignore_ascii_case("NULL") {
        col["mode"] = json!("null");
    } else if d == Pg
        && matches!(text(col, "type"), "BOOLEAN" | "BOOL")
        && (s.eq_ignore_ascii_case("true") || s.eq_ignore_ascii_case("false"))
    {
        col["defaultValue"] = json!(s.eq_ignore_ascii_case("true"));
        col["mode"] = json!("text");
    } else if s.parse::<f64>().is_ok_and(f64::is_finite) {
        col["defaultValue"] = json!(s);
        col["mode"] = json!("number");
    } else if let Some(literal) = s
        .strip_prefix('\'')
        .and_then(|rest| rest.strip_suffix('\''))
    {
        ensure!(
            !literal.replace("''", "").contains('\''),
            "字段 {} 的默认表达式不支持自动转换：{s}",
            text(col, "name")
        );
        col["defaultValue"] = json!(literal.replace("''", "'"));
        col["mode"] = json!("text");
    } else {
        bail!(
            "字段 {} 的默认表达式不支持自动转换：{s}，请手动建表",
            text(col, "name")
        );
    }
    Ok(())
}

pub(crate) fn inspect(db: &mut Db, i: &Value) -> Result<Value> {
    let t = catalog::table(db, i)?;
    let d = db.kind();
    let name = required(&t, "name")?;
    let mut columns = vec![];
    let mut ids = BTreeMap::new();
    for f in array(&t, "columns") {
        let raw = text(f, "type");
        let (base, extra) = raw.split_once('(').unwrap_or((raw, ""));
        let extra = if matches!(
            base,
            "CHARACTER VARYING"
                | "CHARACTER"
                | "CHAR"
                | "VARCHAR"
                | "BINARY"
                | "VARBINARY"
                | "BIT"
                | "BIT VARYING"
                | "NUMERIC"
                | "TIMESTAMP"
                | "DATETIME"
                | "TIME"
                | "DECIMAL"
        ) {
            extra.split(')').next().unwrap_or_default()
        } else {
            ""
        };
        let mut sizes = extra.trim_end_matches(')').split(',');
        let key = format!("c{}", columns.len());
        ids.insert(text(f, "name").to_owned(), key.clone());
        let ty = match base {
            "CHARACTER VARYING" => "VARCHAR",
            "CHARACTER" => "CHAR",
            "TIMESTAMP" if raw.ends_with(" WITH TIME ZONE") => "TIMESTAMPTZ",
            "TIMESTAMP WITHOUT TIME ZONE" => "TIMESTAMP",
            "TIMESTAMP WITH TIME ZONE" => "TIMESTAMPTZ",
            "TIME" if raw.ends_with(" WITH TIME ZONE") => "TIMETZ",
            "TIME WITH TIME ZONE" => "TIMETZ",
            "TIME WITHOUT TIME ZONE" => "TIME",
            _ => base,
        };
        let mode = if f["defaultSql"].is_null() || f["auto"] == true {
            "none"
        } else if d == My
            && !(matches!(ty, "TIMESTAMP" | "DATETIME" | "DATE" | "TIME")
                && (clock_default(d, text(f, "defaultSql")).is_some()
                    || text(f, "defaultSql")
                        .trim()
                        .to_ascii_uppercase()
                        .starts_with("CURRENT_TIMESTAMP")))
        {
            "text"
        } else {
            "original"
        };
        columns.push(json!({"_id":key,"name":f["name"],"type":ty,"typeDefinition":raw,"generated":f["generated"],"extra":f["extra"],
            "length":sizes.next().unwrap_or_default(),"decimals":sizes.next().unwrap_or_default(),
            "primaryKey":f["primary"],"notNull":f["nullable"]==false,"autoIncrement":f["auto"],
            "comment":f["comment"],"mode":mode,"defaultValue":if mode=="none"{""}else{text(f,"defaultSql")}}));
    }
    let table = d.lit(&t["name"])?;
    let schema = d.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
    let (idx,fks)=match d {
        Lite=>(format!("SELECT l.name,l.[unique],x.name,x.desc,l.origin='u' FROM pragma_index_list({table}) l JOIN pragma_index_xinfo(l.name) x WHERE x.[key]=1 AND l.origin<>'pk' ORDER BY l.name,x.seqno"),
        format!("SELECT 'fk_'||id,[from],[table],[to],on_delete,on_update FROM pragma_foreign_key_list({table}) ORDER BY id,seq")),
        My=>(format!("SELECT index_name,non_unique=0,column_name,collation='D',0 FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name={table} AND index_name<>'PRIMARY' ORDER BY index_name,seq_in_index"),
        format!("SELECT k.constraint_name,k.column_name,k.referenced_table_name,k.referenced_column_name,r.delete_rule,r.update_rule FROM information_schema.key_column_usage k JOIN information_schema.referential_constraints r ON r.constraint_schema=k.constraint_schema AND r.constraint_name=k.constraint_name AND r.table_name=k.table_name WHERE k.table_schema=DATABASE() AND k.table_name={table} ORDER BY k.constraint_name,k.ordinal_position")),
        Pg=>(format!("SELECT z.relname,x.indisunique,a.attname,(x.indoption[p.n-1]&1)=1,EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conindid=x.indexrelid AND k.contype='u')
            FROM pg_index x JOIN pg_class t ON t.oid=x.indrelid JOIN pg_namespace s ON s.oid=t.relnamespace JOIN pg_class z ON z.oid=x.indexrelid
            CROSS JOIN LATERAL generate_series(1,x.indnkeyatts) p(n) LEFT JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=x.indkey[p.n-1]
            WHERE s.nspname={schema} AND t.relname={table} AND NOT x.indisprimary ORDER BY z.relname,p.n"),
        format!("SELECT k.conname,a.attname,r.relname,b.attname,k.confdeltype,k.confupdtype FROM pg_constraint k JOIN pg_class t ON t.oid=k.conrelid JOIN pg_namespace s ON s.oid=t.relnamespace JOIN pg_class r ON r.oid=k.confrelid
            CROSS JOIN LATERAL generate_subscripts(k.conkey,1) p(n) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.conkey[p.n] JOIN pg_attribute b ON b.attrelid=r.oid AND b.attnum=k.confkey[p.n]
            WHERE k.contype='f' AND s.nspname={schema} AND t.relname={table} ORDER BY k.conname,p.n"))
    };
    let mut indexes = BTreeMap::new();
    for r in db.exec(&idx, 10000)?.rows {
        let name = r[0].as_str().context("无效索引名")?;
        let f = ids.get(r[2].as_str().unwrap_or_default());
        let index=indexes.entry(name.to_owned()).or_insert_with(||json!({"_id":format!("i:{name}"),"name":name,"type":if yes(&r[1]){"UNIQUE"}else{"INDEX"},"implicit":yes(&r[4]),"columns":[],"desc":[]}));
        index["columns"].as_array_mut().unwrap().push(json!(f));
        if yes(&r[3]) {
            index["desc"].as_array_mut().unwrap().push(json!(f));
        }
    }
    let rule = |v: &Value| {
        match v.as_str().unwrap_or("") {
            "r" => "RESTRICT",
            "a" => "NO ACTION",
            "c" => "CASCADE",
            "n" => "SET NULL",
            "d" => "SET DEFAULT",
            v => v,
        }
        .to_string()
    };
    let mut foreign = BTreeMap::new();
    for r in db.exec(&fks, 10000)?.rows {
        let name = r[0].as_str().context("无效外键名")?;
        let f=foreign.entry(name.to_string()).or_insert_with(||json!({"_id":format!("f:{name}"),"name":name,"columns":[],"referencedTable":r[2],"referencedColumns":[],"onDelete":rule(&r[4]),"onUpdate":rule(&r[5])}));
        f["columns"]
            .as_array_mut()
            .unwrap()
            .push(json!(ids.get(r[1].as_str().unwrap_or_default())));
        f["referencedColumns"]
            .as_array_mut()
            .unwrap()
            .push(r[3].clone());
    }
    if d == Lite {
        let labels = sqlite_fk_names(text(&t, "source"))?;
        if labels.len() == foreign.len() {
            // pragma_foreign_key_list 按声明逆序分配 id。
            for (n, label) in labels.iter().rev().enumerate() {
                if let Some(f) = foreign.get_mut(&format!("fk_{n}")) {
                    f["name"] = json!(label);
                }
            }
        }
    }
    let mut design = json!({"tableName":name,"tableComment":t["comment"],"columns":columns,"indexes":indexes.into_values().collect::<Vec<_>>(),
      "foreignKeys":foreign.into_values().collect::<Vec<_>>(),"tableEngine":"InnoDB","tableCharset":"utf8mb4","tableCollation":"utf8mb4_general_ci"});
    if d == My {
        let info=db.exec(&format!("SELECT engine,table_collation FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name={table}"),1)?;
        if let Some(r) = info.rows.first() {
            design["tableEngine"] = r[0].clone();
            design["tableCollation"] = r[1].clone();
            design["tableCharset"] = json!(r[1].as_str().unwrap_or("").split('_').next());
        }
    }
    if d != My
        && array(&design, "columns")
            .iter()
            .filter(|f| f["primaryKey"] == true)
            .count()
            > 1
    {
        let query = if d == Lite {
            format!("SELECT name FROM pragma_table_xinfo({table}) WHERE pk>0 ORDER BY pk")
        } else {
            format!(
                "SELECT a.attname FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace s ON s.oid=t.relnamespace CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(num,pos) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.num WHERE i.indisprimary AND t.relname={table} AND s.nspname={schema} AND k.pos<=i.indnkeyatts ORDER BY k.pos"
            )
        };
        design["primaryOrder"] = json!(
            db.exec(&query, 1000)?
                .rows
                .iter()
                .map(|r| r[0].clone())
                .collect::<Vec<_>>()
        );
    }
    let source = match d {
        Lite => text(&t, "source").to_owned(),
        My => db
            .exec(&format!("SHOW CREATE TABLE {}", d.table(i)?), 1)?
            .rows
            .first()
            .and_then(|r| r[1].as_str())
            .unwrap_or("")
            .to_owned(),
        Pg => pg_ddl(db, i)?,
    };
    let version = serde_json::to_string(&(&design, &source))?;
    Ok(json!({"success":true,"design":design,"source":source,"version":version,"triggers":[]}))
}

fn safe_word(s: &str) -> Result<&str> {
    ensure!(
        !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'),
        "无效选项"
    );
    Ok(s)
}
fn column(d: Dialect, c: &Value, original: bool) -> Result<String> {
    column_definition(d, c, original, None)
}
fn column_definition(
    d: Dialect,
    c: &Value,
    original: bool,
    generation: Option<&String>,
) -> Result<String> {
    let name = d.ident(required(c, "name")?);
    let ty = required(c, "type")?;
    ensure!(
        ty.chars()
            .all(|v| v.is_ascii_alphanumeric() || v == ' ' || v == '_'),
        "无效字段类型"
    );
    let mut sql = format!("{name} {ty}");
    if d != Lite
        && matches!(
            ty,
            "TIMESTAMP" | "DATETIME" | "TIMESTAMPTZ" | "TIME" | "TIMETZ"
        )
        && !text(c, "length").is_empty()
    {
        let precision = text(c, "length").parse::<u8>()?;
        ensure!(precision <= 6, "字段 {name} 时间精度应为 0 至 6");
        sql.push_str(&format!("({precision})"));
    }
    if !text(c, "length").is_empty()
        && matches!(
            ty,
            "VARCHAR"
                | "CHAR"
                | "NUMERIC"
                | "DECIMAL"
                | "BINARY"
                | "VARBINARY"
                | "BIT"
                | "BIT VARYING"
        )
    {
        let len = text(c, "length").parse::<u32>()?;
        let mut extra = String::new();
        if !text(c, "decimals").is_empty() {
            extra = format!(",{}", text(c, "decimals").parse::<u32>()?);
        }
        sql.push_str(&format!("({len}{extra})"));
    }
    if let Some(clause) = generation {
        ensure!(
            c["generated"] == true && c["autoIncrement"] != true && c["mode"] == "none",
            "字段 {name} 的生成列属性冲突"
        );
        if d == My
            && text(c, "typeDefinition")
                .split_whitespace()
                .any(|s| s.eq_ignore_ascii_case("unsigned"))
        {
            sql.push_str(" UNSIGNED");
        }
        sql.push(' ');
        sql.push_str(clause);
    }
    if c["autoIncrement"] == true {
        sql.push_str(match d {
            Lite => " PRIMARY KEY AUTOINCREMENT",
            My => " AUTO_INCREMENT",
            Pg if c["extra"] == "ALWAYS" => " GENERATED ALWAYS AS IDENTITY",
            Pg => " GENERATED BY DEFAULT AS IDENTITY",
        });
    }
    if c["notNull"] == true {
        sql.push_str(" NOT NULL");
    }
    let default = match text(c, "mode") {
        "none" | "" => None,
        "null" => Some("NULL".into()),
        "text" => Some(if d == My {
            format!("({})", d.lit(&c["defaultValue"])?)
        } else {
            d.lit(&c["defaultValue"])?
        }),
        "number" => {
            let s = text(c, "defaultValue");
            ensure!(s.parse::<f64>()?.is_finite(), "无效数字");
            Some(s.into())
        }
        "original" if original => Some(text(c, "defaultValue").to_owned()),
        mode => Some(clock_default(d, mode).context("不支持的默认值表达式")?),
    };
    if let Some(v) = default {
        sql.push_str(&format!(" DEFAULT {v}"));
    }
    if d == My && !text(c, "comment").is_empty() {
        sql.push_str(&format!(" COMMENT {}", comment(text(c, "comment"))?));
    }
    Ok(sql)
}
fn comment(s: &str) -> Result<String> {
    ensure!(
        !s.contains('\\') && !s.contains('\0'),
        "注释包含无法安全转换的字符"
    );
    Ok(format!("'{}'", s.replace('\'', "''")))
}
fn list(d: Dialect, design: &Value, obj: &Value) -> Result<String> {
    let mut fields = vec![];
    for key in array(obj, "columns") {
        let c = array(design, "columns")
            .iter()
            .find(|c| c["_id"] == *key || c["name"] == *key)
            .context("字段不存在")?;
        fields.push(format!(
            "{}{}",
            d.ident(required(c, "name")?),
            if array(obj, "desc").contains(key) {
                " DESC"
            } else {
                ""
            }
        ));
    }
    ensure!(!fields.is_empty(), "未指定字段");
    Ok(fields.join(", "))
}
pub(crate) fn fk(d: Dialect, i: &Value, design: &Value, f: &Value) -> Result<String> {
    let mut refs = vec![];
    for v in array(f, "referencedColumns") {
        refs.push(d.ident(v.as_str().context("引用字段为空")?));
    }
    ensure!(
        refs.len() == array(f, "columns").len(),
        "外键字段数量不一致"
    );
    for k in ["onDelete", "onUpdate"] {
        ensure!(
            matches!(
                text(f, k),
                "CASCADE" | "NO ACTION" | "RESTRICT" | "SET NULL" | "SET DEFAULT"
            ),
            "无效外键动作"
        );
    }
    Ok(format!(
        "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({}) ON DELETE {} ON UPDATE {}",
        d.ident(required(f, "name")?),
        list(d, design, f)?,
        scope(d, i, required(f, "referencedTable")?),
        refs.join(", "),
        text(f, "onDelete"),
        text(f, "onUpdate")
    ))
}
fn index(d: Dialect, name: &str, design: &Value, f: &Value) -> Result<String> {
    Ok(format!(
        "CREATE {}INDEX {} ON {name} ({})",
        if f["type"] == "UNIQUE" { "UNIQUE " } else { "" },
        d.ident(required(f, "name")?),
        list(d, design, f)?
    ))
}
pub fn create(d: Dialect, i: &Value, design: &Value, original: bool) -> Result<Vec<String>> {
    create_with_generated(d, i, design, original, &BTreeMap::new())
}
pub(crate) fn create_with_generated(
    d: Dialect,
    i: &Value,
    design: &Value,
    original: bool,
    generated: &BTreeMap<String, String>,
) -> Result<Vec<String>> {
    let name = scope(d, i, required(design, "tableName")?);
    let mut parts = vec![];
    let mut indexes = vec![];
    let mut pk = vec![];
    for c in array(design, "columns") {
        parts.push(column_definition(
            d,
            c,
            original,
            generated.get(text(c, "name")),
        )?);
        if c["primaryKey"] == true && !(d == Lite && c["autoIncrement"] == true) {
            pk.push(d.ident(required(c, "name")?));
        }
    }
    ensure!(!parts.is_empty(), "未定义字段");
    let ordered = array(design, "primaryOrder")
        .iter()
        .filter_map(Value::as_str)
        .map(|k| d.ident(k))
        .collect::<Vec<_>>();
    if ordered.len() == pk.len() && pk.iter().all(|v| ordered.contains(v)) {
        pk = ordered;
    }
    if !pk.is_empty() {
        parts.push(format!("PRIMARY KEY ({})", pk.join(", ")));
    }
    for f in array(design, "indexes") {
        if f["implicit"] == true {
            parts.push(format!("UNIQUE ({})", list(d, design, f)?));
        } else if d == My {
            parts.push(format!(
                "{}INDEX {} ({})",
                if f["type"] == "UNIQUE" { "UNIQUE " } else { "" },
                d.ident(required(f, "name")?),
                list(d, design, f)?
            ));
        } else {
            indexes.push(index(d, &name, design, f)?);
        }
    }
    for f in array(design, "foreignKeys") {
        parts.push(fk(d, i, design, f)?);
    }
    let mut stmt = format!("CREATE TABLE {name} (\n  {}\n)", parts.join(",\n  "));
    if d == My && design.get("tableEngine").is_some() {
        stmt.push_str(&format!(
            " ENGINE={} DEFAULT CHARSET={} COLLATE={} COMMENT={}",
            safe_word(text(design, "tableEngine"))?,
            safe_word(text(design, "tableCharset"))?,
            safe_word(text(design, "tableCollation"))?,
            comment(text(design, "tableComment"))?
        ));
    }
    if d == Pg {
        if !text(design, "tableComment").is_empty() {
            indexes.push(format!(
                "COMMENT ON TABLE {name} IS {}",
                d.lit(&design["tableComment"])?
            ));
        }
        for c in array(design, "columns") {
            if !text(c, "comment").is_empty() {
                indexes.push(format!(
                    "COMMENT ON COLUMN {name}.{} IS {}",
                    d.ident(text(c, "name")),
                    d.lit(&c["comment"])?
                ));
            }
        }
    }
    indexes.insert(0, stmt);
    Ok(indexes)
}

pub(crate) fn plan(db: &mut Db, i: &Value) -> Result<Vec<String>> {
    let draft = &i["draft"];
    let d = db.kind();
    let old = text(i, "currentTableName");
    if draft["tableName"] != old || old.is_empty() {
        d.new_table_name(draft, "tableName")?;
    }
    if old.is_empty() {
        return create(d, i, draft, false);
    }
    let mut target = i.clone();
    target["tableName"] = json!(old);
    let current = inspect(db, &target)?;
    ensure!(
        current["version"] == i["version"],
        "原表结构已变化，请重新加载"
    );
    let base = &current["design"];
    let name = scope(d, i, old);
    let mut steps = vec![];
    let old_cols = array(base, "columns");
    let new_cols = array(draft, "columns");
    if d == Lite {
        ensure!(
            draft["tableComment"] == base["tableComment"]
                && new_cols.iter().all(|c| text(c, "comment").is_empty()),
            "SQLite 无原生表注释或列注释，请保留为空"
        );
        if !new_cols.starts_with(old_cols)
            || draft["foreignKeys"] != base["foreignKeys"]
            || new_cols[old_cols.len()..]
                .iter()
                .any(|c| c["primaryKey"] == true)
        {
            return sqlite_rebuild(db, i, base, text(&current, "source"));
        }
        for c in &new_cols[old_cols.len()..] {
            steps.push(format!(
                "ALTER TABLE {name} ADD COLUMN {}",
                column(d, c, false)?
            ));
        }
    }
    for key in ["foreignKeys", "indexes"] {
        let is_fk = key == "foreignKeys";
        for f in array(base, key) {
            if array(draft, key).contains(f) {
                continue;
            }
            ensure!(f["implicit"] != true, "不能直接移除隐式唯一约束");
            let k = required(f, "name")?;
            steps.push(match (d, is_fk) {
                (Lite, true) => bail!("SQLite 变更外键需要重建表，暂不自动执行"),
                (My, true) => format!("ALTER TABLE {name} DROP FOREIGN KEY {}", d.ident(k)),
                (Pg, true) => format!("ALTER TABLE {name} DROP CONSTRAINT {}", d.ident(k)),
                (My, false) => format!("DROP INDEX {} ON {name}", d.ident(k)),
                (_, false) => format!("DROP INDEX {}", scope(d, i, k)),
            });
        }
    }
    if d != Lite {
        steps.extend(alter_columns(d, &name, base, draft)?);
    }
    for f in array(draft, "indexes") {
        if !array(base, "indexes").contains(f) {
            steps.push(index(d, &name, draft, f)?);
        }
    }
    for f in array(draft, "foreignKeys") {
        if !array(base, "foreignKeys").contains(f) {
            ensure!(d != Lite, "SQLite 变更外键需要重建表，暂不自动执行");
            steps.push(format!("ALTER TABLE {name} ADD {}", fk(d, i, draft, f)?));
        }
    }
    if draft["tableName"] != old {
        steps.push(format!(
            "ALTER TABLE {name} RENAME TO {}",
            d.ident(required(draft, "tableName")?)
        ));
    }
    Ok(steps)
}

pub fn dispatch(state: &Backend, db: &mut Db, cmd: &str, i: &Value) -> Result<Value> {
    if cmd == "designer_get_design" {
        return inspect(db, i);
    }
    if cmd == "designer_get_definition" {
        let mut design = inspect(db, i)?["design"].take();
        let cols = design["columns"].clone();
        let field = |id: &Value| {
            cols.as_array()
                .and_then(|a| a.iter().find(|c| c["_id"] == *id))
                .map(|c| c["name"].clone())
                .unwrap_or_default()
        };
        for key in ["indexes", "foreignKeys"] {
            for f in design[key].as_array_mut().unwrap() {
                f["columns"] = Value::Array(array(f, "columns").iter().map(field).collect());
                if key == "foreignKeys" {
                    f["column"] = f["columns"][0].clone();
                    f["referencedColumn"] = f["referencedColumns"][0].clone();
                }
            }
        }
        design["success"] = json!(true);
        return Ok(design);
    }
    let steps = if cmd == "tables_create" {
        db.kind().new_table_name(i, "tableName")?;
        create(db.kind(), i, i, false)?
    } else {
        plan(db, i)?
    };
    let sql = steps
        .iter()
        .map(|s| format!("{s};"))
        .collect::<Vec<_>>()
        .join("\n");
    let rebuild = db.kind() == Lite
        && steps
            .first()
            .is_some_and(|s| s.starts_with("CREATE TABLE \"__nexora_rebuild_"))
        && !text(i, "currentTableName").is_empty();
    if cmd == "designer_plan_design" {
        let count = if rebuild {
            db.exec(
                &format!(
                    "SELECT count(*) FROM {}",
                    Lite.ident(required(i, "currentTableName")?)
                ),
                1,
            )?
            .count()?
        } else {
            0
        };
        return Ok(json!({"success":true,"sql":sql,"rebuild":rebuild,"count":count}));
    }
    if cmd == "designer_apply_design" {
        ensure!(i["sql"] == sql, "变更内容已变化，请重新预览");
        let cfg = connections::config(&*lock(&state.db)?, id(i)?)?;
        ensure!(
            cfg["environment"] != "production" || i["acknowledged"] == true,
            "请确认生产环境变更"
        );
    }
    if db.kind() == My {
        for step in steps {
            db.command(&step)
                .with_context(|| "MySQL DDL 可能已有部分生效，请刷新后核对")?;
        }
    } else {
        if rebuild {
            db.command("PRAGMA foreign_keys=OFF")?;
        }
        let result = (|| -> Result<()> {
            db.command(if rebuild { "BEGIN IMMEDIATE" } else { "BEGIN" })?;
            let change = (|| -> Result<()> {
                if rebuild {
                    ensure!(steps == plan(db, i)?, "结构已变化，请重新预览");
                }
                for step in steps {
                    db.command(&step)?;
                }
                if rebuild {
                    ensure!(
                        db.exec("PRAGMA foreign_key_check", 1)?.rows.is_empty(),
                        "外键完整性检查失败，已回滚"
                    );
                }
                db.command("COMMIT")
            })();
            if change.is_err() {
                db.command("ROLLBACK")?;
            }
            change
        })();
        if rebuild {
            db.command("PRAGMA foreign_keys=ON")?;
        }
        result?;
    }
    let mut target = i.clone();
    if cmd == "designer_apply_design" {
        target["tableName"] = i["draft"]["tableName"].clone();
    }
    inspect(db, &target)
}

fn sqlite_fk_names(sql: &str) -> Result<Vec<String>> {
    let pattern = regex::Regex::new(r#"(?i)\bCONSTRAINT\s+"((?:[^"]|"")+)"\s+FOREIGN\s+KEY\s*\("#)?;
    Ok(pattern
        .captures_iter(sql)
        .map(|m| m[1].replace("\"\"", "\""))
        .collect())
}
fn sqlite_rebuild(db: &mut Db, i: &Value, base: &Value, source: &str) -> Result<Vec<String>> {
    let draft = &i["draft"];
    let old = required(base, "tableName")?;
    let new = required(draft, "tableName")?;
    let table = Lite.ident(old);
    let lit = Lite.lit(&base["tableName"])?;
    // 对无法由设计模型无损表达的定义拒绝重建，避免悄悄丢弃原有约束。
    let declared = regex::Regex::new(r"(?i)\bCONSTRAINT\b")?
        .find_iter(source)
        .count();
    if declared > 0 {
        ensure!(
            declared == sqlite_fk_names(source)?.len()
                && declared == array(base, "foreignKeys").len(),
            "含无法保留名称的约束，请审核迁移 SQL"
        );
    }
    ensure!(!regex::Regex::new(r"(?i)\b(CHECK|COLLATE|GENERATED|AS\s*\(|VIRTUAL|STRICT|WITHOUT|DEFERRABLE|CONFLICT|MATCH)\b")?.is_match(source),"该表含特殊约束或生成列，请通过 SQL 审核迁移");
    let custom=db.exec(&format!("SELECT sql FROM sqlite_schema WHERE tbl_name={lit} AND type='index' AND sql IS NOT NULL"),10000)?;
    for r in custom.rows {
        ensure!(
            !regex::Regex::new(r"(?i)\b(WHERE|COLLATE)\b")?.is_match(r[0].as_str().unwrap_or("")),
            "含部分索引或自定义排序规则，请使用 SQL 迁移"
        );
    }
    let triggers = db.exec(
        &format!(
            "SELECT sql FROM sqlite_schema WHERE tbl_name={lit} AND type='trigger' ORDER BY rowid"
        ),
        10000,
    )?;
    ensure!(!triggers.truncated, "触发器过多");
    let mut temp = draft.clone();
    temp["tableName"] = json!(format!("__nexora_rebuild_{old}"));
    let tmp = Lite.ident(text(&temp, "tableName"));
    let mut dest = vec![];
    let mut src = vec![];
    let mut seen = std::collections::HashSet::new();
    let cols = array(draft, "columns");
    let before = array(base, "columns");
    ensure!(!cols.is_empty(), "必须保留至少一个字段");
    for col in cols {
        ensure!(seen.insert(required(col, "_id")?), "字段标识重复");
        let orig = before.iter().find(|o| o["_id"] == col["_id"]);
        if text(col, "mode") == "original" {
            ensure!(
                orig.is_some_and(
                    |o| o["mode"] == "original" && o["defaultValue"] == col["defaultValue"]
                ),
                "默认表达式发生变化"
            );
        }
        if let Some(orig) = orig {
            dest.push(Lite.ident(required(col, "name")?));
            src.push(Lite.ident(required(orig, "name")?));
        }
    }
    ensure!(!dest.is_empty(), "没有可迁移的原字段，已停止重建");
    let is_alias = |fields: &[Value]| {
        fields.iter().filter(|c| c["primaryKey"] == true).count() == 1
            && fields
                .iter()
                .any(|c| c["primaryKey"] == true && c["type"] == "INTEGER")
    };
    if !is_alias(cols) && !is_alias(before) {
        let alias = ["rowid", "_rowid_", "oid"]
            .into_iter()
            .find(|s| {
                !before
                    .iter()
                    .chain(cols)
                    .any(|c| text(c, "name").eq_ignore_ascii_case(s))
            })
            .context("无法保留隐藏行号")?;
        dest.push(alias.into());
        src.push(alias.into());
    }
    let mut create_sql = create(Lite, i, &temp, true)?;
    let mut steps = vec![
        create_sql.remove(0),
        format!(
            "INSERT INTO {tmp} ({}) SELECT {} FROM {table}",
            dest.join(","),
            src.join(",")
        ),
    ];
    // 保留 AUTOINCREMENT 已分配过但后来删除的最大编号。
    if source.to_ascii_uppercase().contains("AUTOINCREMENT")
        && cols.iter().any(|c| c["autoIncrement"] == true)
    {
        let tmp_lit = Lite.lit(&temp["tableName"])?;
        steps.push(format!("UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name={lit}),0)) WHERE name={tmp_lit}"));
    }
    steps.push(format!("DROP TABLE {table}"));
    steps.push(format!("ALTER TABLE {tmp} RENAME TO {table}"));
    for f in array(draft, "indexes")
        .iter()
        .filter(|f| f["implicit"] != true)
    {
        steps.push(index(Lite, &table, draft, f)?);
    }
    for r in triggers.rows {
        steps.push(r[0].as_str().context("触发器定义不可用")?.to_owned());
    }
    if old != new {
        steps.push(format!("ALTER TABLE {table} RENAME TO {}", Lite.ident(new)));
    }
    Ok(steps)
}

fn alter_columns(d: Dialect, name: &str, base: &Value, draft: &Value) -> Result<Vec<String>> {
    let old = array(base, "columns");
    let cols = array(draft, "columns");
    ensure!(!cols.is_empty(), "至少保留一个字段");
    let mut steps = vec![];
    let pk = |list: &[Value]| {
        list.iter()
            .filter(|c| c["primaryKey"] == true)
            .map(|c| c["_id"].clone())
            .collect::<Vec<_>>()
    };
    ensure!(pk(old) == pk(cols), "变更主键请审核依赖后单独执行");
    if d == Pg {
        let common = |a: &[Value], b: &[Value]| {
            a.iter()
                .filter(|c| b.iter().any(|o| o["_id"] == c["_id"]))
                .map(|c| c["_id"].clone())
                .collect::<Vec<_>>()
        };
        ensure!(
            common(old, cols) == common(cols, old)
                && cols
                    .iter()
                    .take(common(old, cols).len())
                    .all(|c| old.iter().any(|o| o["_id"] == c["_id"])),
            "PostgreSQL 只支持在末尾追加列，物理重排需迁移依赖"
        );
    }
    for o in old {
        if !cols.iter().any(|c| c["_id"] == o["_id"]) {
            steps.push(format!(
                "ALTER TABLE {name} DROP COLUMN {}",
                d.ident(required(o, "name")?)
            ));
        }
    }
    for (pos, col) in cols.iter().enumerate() {
        let orig = old.iter().find(|o| o["_id"] == col["_id"]);
        let order = if d != My {
            String::new()
        } else if pos == 0 {
            " FIRST".into()
        } else {
            format!(" AFTER {}", d.ident(required(&cols[pos - 1], "name")?))
        };
        let Some(o) = orig else {
            steps.push(format!(
                "ALTER TABLE {name} ADD COLUMN {}{order}",
                column(d, col, false)?
            ));
            continue;
        };
        if o == col && (d != My || old.get(pos) == Some(o)) {
            continue;
        }
        let from = d.ident(required(o, "name")?);
        let to = d.ident(required(col, "name")?);
        let original = o["mode"] == col["mode"] && o["defaultValue"] == col["defaultValue"];
        if d == My {
            ensure!(
                o["generated"] != true && !text(o, "extra").to_lowercase().contains("on update"),
                "请保留原生成表达式或自动更新属性，使用 SQL 修改"
            );
            steps.push(format!(
                "ALTER TABLE {name} CHANGE COLUMN {from} {}{order}",
                column(d, col, original)?
            ));
            continue;
        }
        ensure!(
            o["autoIncrement"] == col["autoIncrement"],
            "请通过 SQL 调整标识列"
        );
        if from != to {
            steps.push(format!("ALTER TABLE {name} RENAME COLUMN {from} TO {to}"));
        }
        let prefix = format!("ALTER TABLE {name} ALTER COLUMN {to}");
        if ["type", "length", "decimals"]
            .iter()
            .any(|&k| o[k] != col[k])
        {
            let mut ty = col.clone();
            ty["autoIncrement"] = json!(false);
            ty["notNull"] = json!(false);
            ty["mode"] = json!("none");
            let sql = column(d, &ty, false)?;
            steps.push(format!("{prefix} TYPE {}", sql[to.len()..].trim()));
        }
        if o["notNull"] != col["notNull"] {
            steps.push(format!(
                "{prefix} {} NOT NULL",
                if col["notNull"] == true {
                    "SET"
                } else {
                    "DROP"
                }
            ));
        }
        if !original {
            let sql = column(d, col, false)?;
            if col["mode"] == "none" {
                steps.push(format!("{prefix} DROP DEFAULT"));
            } else {
                let value = sql[to.len()..]
                    .split_once(" DEFAULT ")
                    .context("默认值无效")?
                    .1;
                steps.push(format!("{prefix} SET DEFAULT {value}"));
            }
        }
        if o["comment"] != col["comment"] {
            steps.push(format!(
                "COMMENT ON COLUMN {name}.{to} IS {}",
                d.lit(&col["comment"])?
            ));
        }
    }
    if base["tableComment"] != draft["tableComment"] {
        steps.push(if d == My {
            format!(
                "ALTER TABLE {name} COMMENT={}",
                comment(text(draft, "tableComment"))?
            )
        } else {
            format!(
                "COMMENT ON TABLE {name} IS {}",
                d.lit(&draft["tableComment"])?
            )
        });
    }
    if d == My {
        for (key, setting) in [
            ("tableEngine", "ENGINE"),
            ("tableCharset", "DEFAULT CHARACTER SET"),
            ("tableCollation", "COLLATE"),
        ] {
            if base[key] != draft[key] {
                steps.push(format!(
                    "ALTER TABLE {name} {setting}={}",
                    safe_word(required(draft, key)?)?
                ));
            }
        }
    }
    Ok(steps)
}

fn pg_ddl(db: &mut Db, i: &Value) -> Result<String> {
    let name = Pg.table(i)?;
    let oid = format!("{}::regclass", Pg.lit(&json!(name))?);
    let cols=db.exec(&format!("SELECT quote_ident(a.attname)||' '||format_type(a.atttypid,a.atttypmod)
      ||CASE WHEN a.attidentity='a' THEN ' GENERATED ALWAYS AS IDENTITY'
             WHEN a.attidentity='d' THEN ' GENERATED BY DEFAULT AS IDENTITY'
             WHEN a.attgenerated='v' THEN ' GENERATED ALWAYS AS ('||pg_get_expr(b.adbin,b.adrelid)||') VIRTUAL'
             WHEN a.attgenerated<>'' THEN ' GENERATED ALWAYS AS ('||pg_get_expr(b.adbin,b.adrelid)||') STORED'
             WHEN b.adbin IS NOT NULL THEN ' DEFAULT '||pg_get_expr(b.adbin,b.adrelid) ELSE '' END
      ||CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
      FROM pg_attribute a LEFT JOIN pg_attrdef b ON a.attrelid=b.adrelid AND a.attnum=b.adnum
      WHERE a.attrelid={oid} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum"),10000)?;
    let mut lines = cols
        .rows
        .into_iter()
        .map(|r| text_cell(&r))
        .collect::<Result<Vec<_>>>()?;
    let constraints=db.exec(&format!("SELECT 'CONSTRAINT '||quote_ident(conname)||' '||pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid={oid} AND contype IN ('p','f','u','x','c') ORDER BY conname"),10000)?;
    for r in constraints.rows {
        lines.push(text_cell(&r)?);
    }
    let mut sql = vec![format!(
        "CREATE TABLE {name} (\n  {}\n)",
        lines.join(",\n  ")
    )];
    let rest=db.exec(&format!("SELECT pg_get_indexdef(indexrelid) FROM pg_index x WHERE x.indrelid={oid} AND NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conindid=x.indexrelid AND c.conrelid=x.indrelid)
      UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid={oid} AND NOT tgisinternal
      UNION ALL SELECT 'COMMENT ON TABLE '||{oid}::text||' IS '||quote_literal(obj_description({oid})) WHERE obj_description({oid}) IS NOT NULL
      UNION ALL SELECT 'COMMENT ON COLUMN '||{oid}::text||'.'||quote_ident(attname)||' IS '||quote_literal(col_description(attrelid,attnum)) FROM pg_attribute WHERE attrelid={oid} AND attnum>0 AND col_description(attrelid,attnum) IS NOT NULL ORDER BY 1"),10000)?;
    ensure!(!rest.truncated && !constraints.truncated, "对象数量过多");
    for r in rest.rows {
        sql.push(text_cell(&r)?);
    }
    Ok(sql.join(";\n"))
}
fn text_cell(r: &Value) -> Result<String> {
    Ok(r[0].as_str().context("读取定义失败")?.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transfer_timestamp_defaults() -> Result<()> {
        for (expr, digits, expected) in [
            (
                "CURRENT_TIMESTAMP(3)",
                "3",
                "TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)",
            ),
            (
                "current_timestamp()",
                "",
                "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP",
            ),
            (
                "NOW(6)",
                "6",
                "TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)",
            ),
            (
                "CURRENT_TIMESTAMP",
                "",
                "TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP",
            ),
        ] {
            let mut c = json!({"name":"TIME_STAMP_","type":"TIMESTAMP","notNull":true,"length":digits,"mode":"original","defaultValue":expr});
            normalize_default(My, &mut c)?;
            assert!(column(My, &c, false)?.ends_with(expected));
        }
        for expr in [
            "CURRENT_TIMESTAMP(7)",
            "CURRENT_TIMESTAMP(3) + 1",
            "custom_fn()",
            "'a' || 'b'",
        ] {
            let mut c = json!({"name":"TIME_STAMP_","mode":"original","defaultValue":expr});
            let error = normalize_default(My, &mut c).unwrap_err().to_string();
            assert!(error.contains("TIME_STAMP_") && error.contains(expr));
        }
        Ok(())
    }

    #[test]
    fn sqlite_rebuild_preserves_ids_and_foreign_keys() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE parent(id INTEGER PRIMARY KEY);INSERT INTO parent VALUES(1);CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT,p INT,name TEXT);CREATE INDEX ix_name ON t(name);INSERT INTO t VALUES (7,1,'foo');")?;
        let mut db = Db::Lite(db);
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let key = connections::write(
            &*lock(&state.db)?,
            &json!({"name":"demo","host":":memory:","engine":"SQLite","environment":"development","port":0}),
            None,
        )?;
        let current = inspect(&mut db, &json!({"tableName":"t"}))?;
        let mut draft = current["design"].clone();
        draft["columns"].as_array_mut().unwrap().swap(1, 2);
        draft["foreignKeys"] = json!([{"name":"fk_p","columns":["c1"],"referencedTable":"parent","referencedColumns":["id"],"onDelete":"RESTRICT","onUpdate":"NO ACTION"}]);
        let mut i = json!({"connectionId":key,"currentTableName":"t","version":current["version"],"draft":draft});
        let preview = dispatch(&state, &mut db, "designer_plan_design", &i)?;
        assert_eq!(preview["rebuild"], true);
        i["sql"] = preview["sql"].clone();
        let saved = dispatch(&state, &mut db, "designer_apply_design", &i)?;
        assert_eq!(saved["design"]["foreignKeys"][0]["name"], "fk_p");
        assert_eq!(db.exec("SELECT * FROM t", 1)?.rows[0], json!([7, "foo", 1]));
        assert!(db.command("INSERT INTO t(p) VALUES(2)").is_err());
        i["version"] = saved["version"].clone();
        i["draft"] = saved["design"].clone();
        i["draft"]["foreignKeys"] = json!([]);
        i["sql"] = dispatch(&state, &mut db, "designer_plan_design", &i)?["sql"].clone();
        dispatch(&state, &mut db, "designer_apply_design", &i)?;
        db.command("INSERT INTO t(p) VALUES(2)")?;
        assert_eq!(
            db.exec("SELECT count(*) FROM pragma_index_list('t')", 1)?
                .count()?,
            1
        );
        Ok(())
    }
}
