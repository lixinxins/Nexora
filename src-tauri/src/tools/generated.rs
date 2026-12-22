use super::*;
use engine::Dialect::*;
use std::collections::BTreeMap;

// 只读取 inspect 从数据库取得的建表语句。按字段名提取 AS (...)，
// 不复制整段 DDL，保留传输计划的目标表名、索引和外键选项。
pub(super) fn clauses(d: Dialect, ddl: &str, names: &[&str]) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    let bytes = ddl.as_bytes();
    let mut depth = 0usize;
    let mut field: Option<String> = None;
    let mut after_as = false;
    let mut start = None;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        let rest = &ddl[i..];
        ensure!(
            !rest.starts_with("--")
                && !rest.starts_with("/*")
                && b != b';'
                && !(d == My && b == b'#'),
            "生成列定义含注释或语句分隔符，无法安全复制"
        );
        if b == b'(' {
            if depth == 1 && after_as {
                start = Some(i);
            }
            depth += 1;
            after_as = false;
            i += 1;
            continue;
        }
        if b == b')' {
            depth = depth.checked_sub(1).context("生成列括号不匹配")?;
            i += 1;
            if depth == 0 {
                break;
            }
            if depth == 1
                && let Some(left) = start.take()
            {
                let name = field.as_deref().context("缺少生成列名称")?;
                let tail = ddl[i..]
                    .trim_start()
                    .split(|c: char| !c.is_ascii_alphabetic())
                    .next()
                    .unwrap_or("");
                let storage = match tail.to_ascii_uppercase().as_str() {
                    "STORED" | "PERSISTENT" => "STORED",
                    "VIRTUAL" => "VIRTUAL",
                    _ if d == Lite => "VIRTUAL",
                    _ => bail!("字段 {name} 缺少生成列存储方式"),
                };
                let expr = &ddl[left..i];
                ensure!(
                    names.contains(&name) && expr.len() > 2 && !result.contains_key(name),
                    "字段 {name} 生成表达式无法确认"
                );
                result.insert(
                    name.to_owned(),
                    format!("GENERATED ALWAYS AS {expr} {storage}"),
                );
            }
            after_as = false;
            continue;
        }
        if depth == 1 && b == b',' {
            field = None;
            after_as = false;
            i += 1;
            continue;
        }
        let first = i;
        let quoted = matches!(b, b'\'' | b'"' | b'`') || (d == Lite && b == b'[');
        if quoted {
            let end = if b == b'[' { b']' } else { b };
            i += 1;
            loop {
                ensure!(i < bytes.len(), "生成列定义引号未闭合");
                let ch = bytes[i];
                i += 1;
                if ch == end {
                    if bytes.get(i) != Some(&end) {
                        break;
                    }
                    i += 1;
                } else if ch == b'\\' && d == My && b != b'`' {
                    ensure!(start.is_none(), "生成表达式含依赖 SQL 模式的转义符");
                    i += 1;
                }
            }
        } else {
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric()
                    || bytes[i] >= 128
                    || matches!(bytes[i], b'_' | b'$'))
            {
                i += 1;
            }
            if first == i {
                i += 1;
            }
        }
        if depth == 1 {
            let token = &ddl[first..i];
            after_as = field.is_some() && token.eq_ignore_ascii_case("AS");
            if field.is_none() {
                field = Some(if quoted {
                    let delim = &token[..1];
                    token[1..token.len() - 1].replace(&delim.repeat(2), delim)
                } else {
                    token.to_owned()
                });
            }
        }
    }
    ensure!(
        depth == 0 && result.len() == names.len(),
        "无法完整读取生成列定义"
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "需要独立的本地临时 MySQL 套接字"]
    fn temporary_mysql_generated() -> Result<()> {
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
        db.command("CREATE DATABASE nexora_generated")?;
        db.command("USE nexora_generated")?;
        db.command("CREATE TABLE acc_visitor_flow_config(id BIGINT PRIMARY KEY, deleted INT, active_id BIGINT GENERATED ALWAYS AS (CASE WHEN deleted=0 THEN id ELSE NULL END) STORED, flag INT AS (deleted+1) VIRTUAL, UNIQUE KEY uk(active_id))")?;
        let loc = json!({"databaseName":"nexora_generated","tableName":"acc_visitor_flow_config"});
        let src = designer::inspect(&mut db, &loc)?;
        let native = super::super::native::mysql(
            &src,
            &src["design"],
            &json!({"tableName":"native_copy"}),
            true,
        )?;
        db.command(&native[0])?;
        db.command("INSERT INTO native_copy(id,deleted) VALUES(7,0)")?;
        assert_eq!(
            db.exec("SELECT active_id FROM native_copy", 1)?.rows[0][0],
            "7"
        );
        let mut draft = src["design"].clone();
        draft["tableName"] = json!("flow_copy");
        let names = array(&src["design"], "columns")
            .iter()
            .filter(|c| c["generated"] == true)
            .map(|c| text(c, "name"))
            .collect::<Vec<_>>();
        assert_eq!(names, vec!["active_id", "flag"]);
        let generated = clauses(My, text(&src, "source"), &names)?;
        for sql in designer::create_with_generated(My, &loc, &draft, false, &generated)? {
            db.command(&sql)?;
        }
        db.command("INSERT INTO flow_copy(id,deleted) VALUES (5,0)")?;
        assert_eq!(
            db.exec("SELECT active_id,flag FROM flow_copy", 1)?.rows[0],
            json!(["5", "1"])
        );
        db.command("UPDATE flow_copy SET deleted=1")?;
        assert_eq!(
            db.exec("SELECT active_id,flag FROM flow_copy", 1)?.rows[0],
            json!([null, "2"])
        );
        Ok(())
    }
    #[test]
    fn native_definitions() -> Result<()> {
        let sql = "CREATE TABLE `acc_visitor_flow_config` (`id` bigint NOT NULL, `active_id` bigint GENERATED ALWAYS AS ((case when (`deleted` = 0) then `id` else NULL end)) STORED, UNIQUE KEY `uk_active` (`active_id`)) ENGINE=InnoDB";
        let expr = clauses(My, sql, &["active_id"])?;
        assert_eq!(
            expr["active_id"],
            "GENERATED ALWAYS AS ((case when (`deleted` = 0) then `id` else NULL end)) STORED"
        );
        let sql = r#"CREATE TABLE public.t (a int, "汇总" int GENERATED ALWAYS AS ((a + 1)) STORED NOT NULL); CREATE INDEX idx ON public.t(a)"#;
        assert_eq!(
            clauses(Pg, sql, &["汇总"])?["汇总"],
            "GENERATED ALWAYS AS ((a + 1)) STORED"
        );
        assert!(clauses(My, "CREATE TABLE t(a int AS (1); DROP TABLE t)", &["a"]).is_err());
        assert!(clauses(Lite, "CREATE TABLE t(a int AS (x+1))", &["other"]).is_err());
        Ok(())
    }
}
