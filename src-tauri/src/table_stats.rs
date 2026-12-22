use crate::*;
use engine::{Data, Db, Dialect::*};

// Map by position since drivers differ in how they case unquoted aliases.
pub fn records(data: Data, keys: &str) -> Result<Vec<Value>> {
    ensure!(!data.truncated, "统计结果过多，请缩小范围");
    let keys: Vec<_> = keys.split_whitespace().collect();
    data.rows
        .into_iter()
        .map(|row| {
            let fields = row.as_array().context("无效的统计结果")?;
            ensure!(fields.len() == keys.len(), "统计字段不匹配");
            Ok(Value::Object(
                keys.iter()
                    .zip(fields)
                    .map(|(k, v)| (k.to_string(), v.clone()))
                    .collect(),
            ))
        })
        .collect()
}

pub fn read(db: &mut Db, i: &Value) -> Result<Value> {
    let d = db.kind();
    let (sql, keys) = match d {
        My => ("SELECT t.table_name,t.table_rows,t.data_length,t.index_length,t.data_length+t.index_length,
            t.engine,t.table_collation,c.character_set_name,t.auto_increment,t.create_time,t.update_time
            FROM information_schema.tables t LEFT JOIN information_schema.collation_character_set_applicability c
            ON c.collation_name=t.table_collation WHERE t.table_schema=DATABASE() AND t.table_type='BASE TABLE'".to_string(),
            "name rows dataSize indexSize totalSize engine collation charset autoIncrement created updated"),
        Pg => {
            let schema = Pg.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
            (format!("SELECT c.relname,CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint END,
                pg_table_size(c.oid),pg_indexes_size(c.oid),pg_total_relation_size(c.oid),
                pg_get_userbyid(c.relowner),greatest(s.last_analyze,s.last_autoanalyze),
                greatest(s.last_vacuum,s.last_autovacuum),s.seq_scan,s.idx_scan,s.n_tup_ins,s.n_tup_upd,
                s.n_tup_del,s.n_live_tup,s.n_dead_tup
                FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                LEFT JOIN pg_catalog.pg_stat_user_tables s ON s.relid=c.oid
                WHERE n.nspname={schema} AND c.relkind='r'"),
             "name rows dataSize indexSize totalSize owner analyzed vacuumed seqScan idxScan inserted updatedRows deleted live dead")
        }
        Lite => ("SELECT s.tbl_name,SUM(CASE WHEN s.type='table' THEN b.pgsize ELSE 0 END),
            SUM(CASE WHEN s.type='index' THEN b.pgsize ELSE 0 END),SUM(b.pgsize)
            FROM dbstat b JOIN sqlite_schema s ON s.name=b.name
            WHERE b.aggregate=TRUE AND s.type IN ('index','table') GROUP BY s.tbl_name".to_string(),
            "name dataSize indexSize totalSize"),
    };
    let mut rows = records(db.exec(&sql, 200000)?, keys)?;
    // SQLite has no cheap live row count. Reuse ANALYZE estimates when present.
    if d == Lite
        && !db
            .exec("SELECT 1 FROM sqlite_schema WHERE name='sqlite_stat1'", 1)?
            .rows
            .is_empty()
    {
        let data = db.exec(
            "SELECT tbl,MAX(CAST(stat AS INTEGER)) FROM sqlite_stat1
            WHERE idx IS NULL OR idx=tbl OR EXISTS (
              SELECT 1 FROM pragma_index_list(sqlite_stat1.tbl) i
              WHERE i.name=sqlite_stat1.idx AND i.partial=0
            ) GROUP BY tbl",
            200000,
        )?;
        let counts: HashMap<_, _> = data
            .rows
            .iter()
            .filter_map(|r| Some((r[0].as_str()?, r[1].as_i64()?)))
            .collect();
        for row in &mut rows {
            if let Some(value) = counts.get(text(row, "name")) {
                row["rows"] = json!(value);
            }
        }
    }
    let relations = match d {
        My => "SELECT table_name,referenced_table_name,constraint_name,constraint_schema,unique_constraint_schema
            FROM information_schema.referential_constraints WHERE constraint_schema=DATABASE() OR unique_constraint_schema=DATABASE()".to_string(),
        Pg => {
            let schema = Pg.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
            format!("SELECT s.relname,t.relname,f.conname,n.nspname,m.nspname FROM pg_constraint f
                JOIN pg_class s ON s.oid=f.conrelid JOIN pg_namespace n ON n.oid=s.relnamespace
                JOIN pg_class t ON t.oid=f.confrelid JOIN pg_namespace m ON m.oid=t.relnamespace
                WHERE f.contype='f' AND (n.nspname={schema} OR m.nspname={schema})")
        }
        Lite => r#"SELECT s.name,f."table",f.id,'main','main' FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) f
            WHERE s.type='table' AND f.seq=0"#.to_string()
    };
    let mut result = json!({"success":true,"stats":rows});
    if d == Pg {
        let schema = Pg.lit(&json!(i["schemaName"].as_str().unwrap_or("public")))?;
        let sql = format!("SELECT t.relname, x.relname, pg_relation_size(x.oid), a.amname FROM pg_index i
            JOIN pg_class t ON t.oid=i.indrelid JOIN pg_class x ON x.oid=i.indexrelid
            JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_am a ON a.oid=x.relam WHERE n.nspname={schema}");
        if let Ok(items) = db
            .exec(&sql, 200000)
            .and_then(|data| records(data, "table name size method"))
        {
            result["indexStats"] = Value::Array(items);
        }
    }
    match db
        .exec(&relations, 200000)
        .and_then(|data| records(data, "from to constraint fromSchema toSchema"))
    {
        Ok(items) => result["relations"] = Value::Array(items),
        Err(e) => result["relationError"] = json!(e.to_string()),
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sqlite_sizes_include_indexes() -> Result<()> {
        let mut db = Db::Lite(Connection::open_in_memory()?);
        db.command("CREATE TABLE books(id INTEGER PRIMARY KEY, title TEXT)")?;
        db.command("CREATE INDEX ix_title ON books(title)")?;
        let result = read(&mut db, &json!({}))?;
        let table = &result["stats"][0];
        assert_eq!(table["name"], "books");
        assert!(table["indexSize"].as_i64().unwrap() > 0);
        assert_eq!(
            table["totalSize"],
            table["dataSize"].as_i64().unwrap() + table["indexSize"].as_i64().unwrap()
        );
        assert!(table["rows"].is_null());
        db.command("INSERT INTO books VALUES (1, 'a'),(2, 'b')")?;
        db.command("ANALYZE books")?;
        let analyzed = read(&mut db, &json!({}))?;
        assert_eq!(analyzed["stats"][0]["rows"], 2);
        db.command("CREATE TABLE reviews(book INTEGER REFERENCES books(id))")?;
        let related = read(&mut db, &json!({}))?;
        assert_eq!(related["relations"][0]["from"], "reviews");
        assert_eq!(related["relations"][0]["to"], "books");
        Ok(())
    }
}
