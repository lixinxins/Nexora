use super::*;
use base64::Engine;

pub(crate) fn prepare_session(db: &mut Db, fields: &[&Value]) -> Result<()> {
    if db.kind() == My && fields.iter().any(|c| c["auto"] == true) {
        // 传输独占连接，归还时连接池会恢复会话。显式写入的 0 必须保留原主键。
        db.command("SET SESSION sql_mode = IF(FIND_IN_SET('NO_AUTO_VALUE_ON_ZERO', @@SESSION.sql_mode), @@SESSION.sql_mode, CONCAT_WS(',', NULLIF(@@SESSION.sql_mode,''), 'NO_AUTO_VALUE_ON_ZERO'))")
            .context("无法启用保留自增列零值的会话设置")?;
    }
    Ok(())
}

// DELETE 可能通过外键改动本次传输以外的数据。普通 RESTRICT 仍由数据库检查。
pub(crate) fn check_replace(db: &mut Db, loc: &Value) -> Result<()> {
    let name = db.kind().lit(&loc["tableName"])?;
    check_references(db, loc, &name)
}

pub(crate) fn check_references(db: &mut Db, loc: &Value, names: &str) -> Result<()> {
    let sql = match db.kind() {
        My => format!("SELECT referenced_table_name,table_name FROM information_schema.referential_constraints
            WHERE unique_constraint_schema=DATABASE() AND referenced_table_name IN ({names})
            AND (constraint_schema<>DATABASE() OR BINARY table_name<>BINARY referenced_table_name)
            AND delete_rule IN ('CASCADE','SET NULL','SET DEFAULT') LIMIT 1"),
        Lite => format!("SELECT f.[table],t.name FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
            WHERE t.type='table' AND f.[table] COLLATE NOCASE IN ({names}) AND t.name<>f.[table] COLLATE NOCASE
            AND f.on_delete IN ('CASCADE','SET NULL','SET DEFAULT') LIMIT 1"),
        Pg => format!("SELECT t.relname,k.conrelid::regclass::text FROM pg_constraint k
            JOIN pg_class t ON t.oid=k.confrelid JOIN pg_namespace s ON s.oid=t.relnamespace
            WHERE k.contype='f' AND s.nspname={} AND t.relname IN ({names}) AND k.conrelid<>k.confrelid
            AND k.confdeltype IN ('c','n','d') LIMIT 1", Pg.lit(&json!(loc["schemaName"].as_str().unwrap_or("public")))?),
    };
    if let Some(row) = db.exec(&sql, 1)?.rows.first() {
        bail!(
            "清空 {} 可能通过外键影响 {}，请改用插入或更新",
            row[0],
            row[1]
        );
    }
    Ok(())
}

pub(crate) fn check_drop(db: &mut Db, loc: &Value) -> Result<()> {
    let name = db.kind().lit(&loc["tableName"])?;
    let sql = match db.kind() {
        Lite => format!(
            "SELECT t.name FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f WHERE t.type='table' AND f.[table] COLLATE NOCASE={name} AND t.name<>f.[table] COLLATE NOCASE LIMIT 1"
        ),
        My => format!(
            "SELECT table_name FROM information_schema.referential_constraints WHERE unique_constraint_schema=DATABASE() AND referenced_table_name={name} AND (constraint_schema<>DATABASE() OR BINARY table_name<>BINARY referenced_table_name) LIMIT 1"
        ),
        Pg => return Ok(()), // DROP TABLE 默认 RESTRICT，依赖存在时数据库拒绝删除。
    };
    if let Some(row) = db.exec(&sql, 1)?.rows.first() {
        bail!(
            "目标表 {} 被 {} 的外键引用，未删除任何关联数据",
            text(loc, "tableName"),
            row[0]
        );
    }
    Ok(())
}

pub(crate) fn column_type(field: &Value) -> &str {
    field["typeDefinition"]
        .as_str()
        .unwrap_or_else(|| text(field, "type"))
}

fn base_type(ty: &str) -> &str {
    ty.split(['(', ' ']).next().unwrap_or_default()
}

pub(crate) fn projection(d: Dialect, field: &Value) -> String {
    let col = d.ident(text(field, "name"));
    match (d, base_type(column_type(field))) {
        // MySQL 文本协议中的 BIT 是大端字节串，不能把 0x00、0x01 当 UTF-8 数字。
        (My, "BIT") => format!("CAST({col} AS UNSIGNED) AS {col}"),
        // 固定输出格式，不依赖 PostgreSQL 会话的 bytea_output 设置。
        (Pg, "BYTEA") => format!("encode({col},'base64') AS {col}"),
        _ => col,
    }
}

pub(crate) fn convert(
    v: &Value,
    source: Dialect,
    ty: &str,
    target: Dialect,
    field: &Value,
    rule: &str,
) -> Result<Value> {
    let dst = text(field, "type");
    let mut value = match (source, base_type(ty), v.as_str()) {
        (My, "BIT", Some(s)) => {
            let bits = s.parse::<u64>().context("无效 BIT 值")?;
            if target == Pg && base_type(dst) == "BIT" {
                let width = ty
                    .strip_prefix("BIT(")
                    .and_then(|s| s.strip_suffix(')'))
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(1)
                    .clamp(1, 64);
                json!(format!("{bits:0width$b}"))
            } else if target == Lite && bits > i64::MAX as u64 && dst == "TEXT" {
                json!(s)
            } else {
                json!(bits)
            }
        }
        (My, "BINARY" | "VARBINARY" | "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB", Some(s)) => {
            engine::binary(s.as_bytes())
        }
        (Pg, "BYTEA", Some(s)) => {
            let encoded = s.replace('\n', "");
            let bytes = base64::engine::general_purpose::STANDARD.decode(&encoded)?;
            engine::binary(&bytes)
        }
        (Pg, "BOOLEAN" | "BOOL", Some("t" | "true")) => json!(true),
        (Pg, "BOOLEAN" | "BOOL", Some("f" | "false")) => json!(false),
        (Pg, "BIT", Some(s)) if target == My && base_type(dst) == "BIT" => {
            json!(u64::from_str_radix(s, 2).context("BIT 超出 MySQL 字段范围")?)
        }
        _ => v.clone(),
    };
    if let Some(s) = value.as_str() {
        value = match rule {
            "trim" => json!(s.trim()),
            "null" if s.is_empty() => Value::Null,
            "upper" => json!(s.to_uppercase()),
            "lower" => json!(s.to_lowercase()),
            "date" => json!(
                chrono::NaiveDate::parse_from_str(
                    s.get(..10).context("日期需包含完整的年月日")?,
                    "%Y-%m-%d"
                )?
                .to_string()
            ),
            _ => value,
        };
    }
    if target == Pg && dst != "BYTEA" {
        ensure!(!value.is_object(), "二进制数据需要 BYTEA 目标列");
        ensure!(
            !value.as_str().is_some_and(|s| s.contains('\0')),
            "PostgreSQL 文本不支持空字符，请使用 BYTEA"
        );
    }
    ensure!(
        !value.is_null() || field["nullable"] != false,
        "目标字段不允许 NULL"
    );
    if target == Lite
        && dst.contains("INT")
        && let Some(s) = value.as_str()
    {
        ensure!(
            !s.parse::<u64>().is_ok_and(|n| n > i64::MAX as u64),
            "超出 SQLite 有符号整数范围"
        );
    }
    if target == My
        && base_type(dst) == "BIT"
        && let Some(s) = value.as_str()
    {
        value = json!(s.parse::<u64>().context("BIT 需要非负整数")?);
    }
    Ok(value)
}

pub(crate) fn writable_fields<'a>(meta: &'a Value, names: &[String]) -> Result<Vec<&'a Value>> {
    let columns: HashMap<_, _> = array(meta, "columns")
        .iter()
        .filter(|f| f["generated"] != true)
        .map(|f| (text(f, "name"), f))
        .collect();
    names
        .iter()
        .map(|n| {
            columns
                .get(n.as_str())
                .copied()
                .with_context(|| format!("目标字段 {n} 不存在或为生成列"))
        })
        .collect()
}

fn row_size(row: &[Value]) -> usize {
    row.iter()
        .map(|v| match v {
            Value::String(s) => s.len() + 8,
            Value::Object(_) => text(v, "base64").len() + 8,
            _ => 16,
        })
        .sum()
}

pub(crate) fn cache(
    db: &mut Db,
    sql: &str,
    batch: usize,
    mut check: impl FnMut() -> Result<()>,
) -> Result<engine::Data> {
    let mut data = engine::Data {
        stream: true,
        ..Default::default()
    };
    let mut limit = batch;
    let mut bytes = 0usize;
    db.visit(sql, &mut |row| {
        check()?;
        if data.rows.len() < limit {
            bytes += row_size(row.as_array().context("记录格式错误")?);
            if bytes > 8 * 1024 * 1024 {
                limit = data.rows.len();
            }
        }
        data.push(row.clone(), limit)
    })
    .context("缓存源表 SELECT 结果失败")?;
    Ok(data)
}

pub(crate) type WriteBatch<'a> = dyn Fn(&mut Db, &[Vec<Value>], usize) -> Result<u64> + 'a;

pub(crate) struct Batch<'a> {
    dest: &'a str,
    names: &'a [String],
    fields: &'a [&'a Value],
    limit: usize,
    pending: Vec<Vec<Value>>,
    bytes: usize,
    written: usize,
    pub(crate) writer: Option<&'a WriteBatch<'a>>,
}

impl<'a> Batch<'a> {
    pub(crate) fn new(
        dest: &'a str,
        names: &'a [String],
        fields: &'a [&'a Value],
        batch: usize,
    ) -> Self {
        // 给两种网络协议的参数个数上限留出余量。
        let limit = batch.min(60_000 / names.len().max(1)).max(1);
        Self {
            dest,
            names,
            fields,
            limit,
            pending: vec![],
            bytes: 0,
            written: 0,
            writer: None,
        }
    }

    pub(crate) fn written(&self) -> usize {
        self.written
    }
    pub(crate) fn push(&mut self, db: &mut Db, row: Vec<Value>) -> Result<()> {
        const MAX_BYTES: usize = 512 * 1024;
        let size = row_size(&row);
        if self.bytes + size > MAX_BYTES {
            self.flush(db)?;
        }
        self.bytes += size;
        self.pending.push(row);
        // SQLite bundled 的单条语句最多 32766 个参数。
        let full = db.kind() == Lite && (self.pending.len() + 1) * self.names.len() > 32_766;
        if full || self.pending.len() >= self.limit || self.bytes >= MAX_BYTES {
            self.flush(db)?;
        }
        Ok(())
    }

    pub(crate) fn flush(&mut self, db: &mut Db) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let first = self.written + 1;
        let last = self.written + self.pending.len();
        let inserted = match self.writer {
            Some(write) => write(db, &self.pending, first),
            None => db.insert_rows(self.dest, self.names, self.fields, &self.pending),
        }
        .with_context(|| format!("INSERT INTO {} 失败，源结果第 {first}–{last} 行", self.dest))?;
        ensure!(
            inserted == self.pending.len() as u64,
            "INSERT INTO {} 第 {first}–{last} 行应写入 {} 行，实际 {inserted} 行",
            self.dest,
            self.pending.len()
        );
        self.written = last;
        self.pending.clear();
        self.bytes = 0;
        Ok(())
    }
}
