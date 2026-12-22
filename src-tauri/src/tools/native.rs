use super::*;
use engine::Dialect::*;

// 只接受 inspect 生成的 SHOW CREATE TABLE，按顶层逗号拆分并重建约束。
fn mysql_parts(sql: &str) -> Result<(Vec<&str>, &str)> {
    let mut parts = Vec::new();
    let mut depth = 0;
    let mut start = 0;
    let mut quote = None;
    let mut chars = sql.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if let Some(q) = quote {
            if ch == '\\' && q != '`' {
                chars.next();
            } else if ch == q {
                if chars.peek().is_some_and(|(_, c)| *c == q) {
                    chars.next();
                } else {
                    quote = None;
                }
            }
            continue;
        }
        match ch {
            '`' | '\'' | '"' => quote = Some(ch),
            '(' => {
                depth += 1;
                if depth == 1 {
                    start = idx + 1
                }
            }
            ')' if depth == 1 => {
                parts.push(sql[start..idx].trim());
                return Ok((parts, &sql[idx + 1..]));
            }
            ')' => depth -= 1,
            ',' if depth == 1 => {
                parts.push(sql[start..idx].trim());
                start = idx + 1;
            }
            ';' => bail!("建表定义含多条语句"),
            _ => (),
        }
    }
    bail!("无法读取 MySQL 建表定义")
}
pub(super) fn mysql(
    source: &Value,
    draft: &Value,
    target: &Value,
    indexes: bool,
) -> Result<Vec<String>> {
    let (parts, options) = mysql_parts(required(source, "source")?)?;
    let mut kept = Vec::new();
    let mut columns = 0;
    for p in parts {
        let upper = p.to_ascii_uppercase();
        if p.starts_with('`') {
            columns += 1;
        } else if upper.starts_with("CONSTRAINT ") && upper.contains(" FOREIGN KEY ") {
            continue;
        } else if !indexes && !upper.starts_with("PRIMARY KEY") && !upper.starts_with("CONSTRAINT ")
        {
            continue;
        }
        kept.push(p.to_owned())
    }
    ensure!(
        columns == array(draft, "columns").len(),
        "无法完整匹配 MySQL 字段，请检查源表定义"
    );
    for fk in array(draft, "foreignKeys") {
        kept.push(designer::fk(My, target, draft, fk)?);
    }
    let options = options.trim();
    ensure!(
        options.to_ascii_uppercase().starts_with("ENGINE=INNODB")
            && !options.contains(';')
            && !regex::Regex::new(
                r"(?i)\b(DATA DIRECTORY|INDEX DIRECTORY|TABLESPACE|CONNECTION)\s*="
            )?
            .is_match(options),
        "请先建立 InnoDB 目标表，检查表空间及目录设置"
    );
    Ok(vec![format!(
        "CREATE TABLE {} (\n  {}\n) {}",
        My.table(target)?,
        kept.join(",\n  "),
        options
    )])
}

pub(super) fn dependency_order(mut list: Vec<Value>) -> Result<Vec<Value>> {
    use std::collections::{BTreeSet, HashMap};
    let mut counts = vec![0usize; list.len()];
    let mut children = vec![Vec::new(); list.len()];
    let ids = list
        .iter()
        .enumerate()
        .map(|(i, t)| (text(&t["target"], "tableName"), i))
        .collect::<HashMap<_, _>>();
    for (i, step) in list.iter().enumerate() {
        for name in array(step, "depends") {
            if let Some(&parent) = name.as_str().and_then(|key| ids.get(key)) {
                if i != parent {
                    counts[i] += 1;
                    children[parent].push(i);
                }
            }
        }
    }
    let mut ready = (0..list.len())
        .filter(|i| counts[*i] == 0)
        .collect::<BTreeSet<_>>();
    let mut ordered = Vec::with_capacity(list.len());
    while let Some(i) = ready.pop_first() {
        ordered.push(list[i].take());
        for &child in &children[i] {
            counts[child] -= 1;
            if counts[child] == 0 {
                ready.insert(child);
            }
        }
    }
    ensure!(
        ordered.len() == list.len(),
        "外键存在循环依赖，请先处理目标表约束，传输后使用结构对比添加约束"
    );
    Ok(ordered)
}
#[test]
fn cycle_is_detected() {
    let steps = vec![
        json!({"target":{"tableName":"a"},"depends":["b"]}),
        json!({"target":{"tableName":"b"},"depends":["a"]}),
    ];
    assert!(dependency_order(steps).is_err());
}
#[test]
fn mysql_preserves_native_types() -> Result<()> {
    let source = json!({"source":"CREATE TABLE `a` (\n `id` bigint unsigned NOT NULL, `v` enum('A, B','C') DEFAULT 'C', PRIMARY KEY (`id`), KEY `k` (`v`), CONSTRAINT `x` CHECK ((`id` > 0))) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"});
    let sql = &mysql(
        &source,
        &json!({"columns":[{},{}]}),
        &json!({"tableName":"Order_ID"}),
        false,
    )?[0];
    assert!(
        sql.starts_with("CREATE TABLE `Order_ID` (")
            && sql.contains("bigint unsigned")
            && sql.contains("'A, B'")
            && sql.contains("CHECK")
            && !sql.contains("KEY `k`")
    );
    Ok(())
}
