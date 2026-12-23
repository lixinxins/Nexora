// 预览和执行都核对历史。认领旧任务与保存新任务的初始进度在一个本地事务中完成。
use super::*;
use std::collections::HashSet;

fn same_endpoint(a: &Value, b: &Value) -> bool {
    ["connectionId", "databaseName", "schemaName"]
        .iter()
        .all(|k| a[*k] == b[*k])
}

pub(super) fn parent(db: &Connection, input: &Value) -> Result<Value> {
    let Some(key) = input["resumeId"].as_str() else {
        return Ok(Value::Null);
    };
    let raw: String = db
        .query_row(
            "SELECT payload FROM nexora_tools WHERE kind='job' AND id=?1",
            [key],
            |r| r.get(0),
        )
        .context("原任务不存在，请刷新任务中心")?;
    let prev: Value = serde_json::from_str(&raw)?;
    ensure!(
        prev["mode"] == "transfer"
            && !array(&prev, "remaining").is_empty()
            && !matches!(
                text(&prev, "status"),
                "running" | "queued" | "cancelling" | "success"
            )
            && prev["resumedBy"].is_null(),
        "该记录已续传或不可恢复，请使用最新任务"
    );
    for side in ["source", "target"] {
        ensure!(
            same_endpoint(&prev["config"][side], &input[side]),
            "续传需使用原连接、库和模式，切换目标请新建任务"
        );
    }
    Ok(prev)
}

pub(super) fn target<'a>(config: &'a Value, source: &'a str) -> &'a str {
    if config["scope"] == "single" {
        for name in [
            text(config, "targetName").trim(),
            text(&config["target"], "tableName"),
        ] {
            if !name.is_empty() {
                return name;
            }
        }
    }
    config["renames"]
        .get(source)
        .and_then(Value::as_str)
        .unwrap_or(source)
}
pub(super) fn missing(prev: &Value) -> Vec<String> {
    if prev["emptyStructureChecked"] == true
        || prev["config"]["content"] != "both"
        || prev["config"]["scope"] == "single"
    {
        return array(prev, "missingOnly")
            .iter()
            .filter_map(|n| n.as_str().map(str::to_owned))
            .collect();
    }
    let names = prev["config"]["renames"].as_object();
    array(prev, "skipped")
        .iter()
        .filter_map(|t| {
            let name = t.as_str()?;
            Some(
                names
                    .and_then(|m| m.iter().find(|(_, dest)| *dest == name))
                    .map_or(name, |(src, _)| src)
                    .to_owned(),
            )
        })
        .collect()
}

// 相同源和目标的独立任务也可能覆盖旧记录中的待处理表。
pub(super) fn overlaps(db: &Connection, input: &Value, prev: &Value) -> Result<HashSet<String>> {
    let mut stmt=db.prepare("SELECT payload FROM nexora_tools WHERE kind='job' AND json_extract(payload,'$.mode')='transfer' AND id<>?1")?;
    let mut seen = HashSet::new();
    let pending: HashSet<_> = array(prev, "remaining")
        .iter()
        .filter_map(Value::as_str)
        .map(|n| target(&prev["config"], n))
        .collect();
    for row in stmt.query_map([text(prev, "id")], |r| r.get::<_, String>(0))? {
        let item: Value = serde_json::from_str(&row?)?;
        if !["source", "target"]
            .iter()
            .all(|k| same_endpoint(&item["config"][*k], &input[*k]))
        {
            continue;
        }
        let newer = !prev.is_null() && item["started"].as_i64() > prev["started"].as_i64();
        for name in array(&item, "committed").iter().filter_map(Value::as_str) {
            ensure!(
                !newer || !pending.contains(name),
                "更新的任务已提交 {name}，旧任务已失效，请从任务中心最新记录继续"
            );
            seen.insert(name.to_owned());
        }
    }
    Ok(seen)
}

pub(super) fn claim(job: &Job, preview: &Value) -> Result<Value> {
    let mut db = lock(&job.state.db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let prev = parent(&tx, preview)?;
    let mut entry = lock(&job.entry)?;
    if !prev.is_null() {
        overlaps(&tx, preview, &prev)?;
        ensure!(tx.execute("UPDATE nexora_tools SET payload=json_set(payload,'$.resumedBy',?1) WHERE kind='job' AND id=?2 AND json_extract(payload,'$.resumedBy') IS NULL",params![job.key,text(&prev,"id")])?==1,"任务已续传");
        entry["parentId"] = prev["id"].clone();
        for k in [
            "committed",
            "rows",
            "createdOnly",
            "checkpoint",
            "uncertain",
        ] {
            entry[k] = prev[k].clone();
        }
        if entry["uncertain"].is_null() && prev["status"] == "interrupted" {
            entry["uncertain"] = prev["currentTable"].clone();
        }
    }
    for k in ["committed", "createdOnly"] {
        if !entry[k].is_array() {
            entry[k] = json!([]);
        }
    }
    entry["skipped"] = preview["priorSkipped"].clone();
    entry["remaining"] = preview["pending"].clone();
    entry["missingOnly"] = preview["missingOnly"].clone();
    entry["emptyStructureChecked"] = json!(true);
    save_record(&tx, "job", &job.key, &entry)?;
    tx.commit()?;
    Ok(entry.clone())
}
