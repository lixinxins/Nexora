use crate::*;
use rusqlite::{Connection, OptionalExtension, params};

const LIST:&str="SELECT json_object('id',c.id,'name',c.name,'engine',c.engine,'host',c.host,'port',c.port,
    'username',c.username,'defaultDatabase',c.database_name,'environment',c.environment,'color',c.color,
    'groupId',c.group_id,'groupName',g.name,'sortOrder',c.sort_order,
    'ssh',json_object('enabled',c.ssh_enabled,'host',c.ssh_host,'port',c.ssh_port,'username',c.ssh_username,
        'authType',c.ssh_auth_type,'privateKeyPath',c.ssh_private_key_path),
    'ssl',json_object('enabled',c.ssl_enabled,'rejectUnauthorized',c.ssl_reject_unauthorized,
        'caPath',c.ssl_ca_path,'certPath',c.ssl_cert_path,'keyPath',c.ssl_key_path),
    'savePassword',n.account IS NOT NULL)
    FROM saved_connections c LEFT JOIN connection_groups g ON g.id=c.group_id
    LEFT JOIN nexora_credentials n ON n.connection_id=c.id";

pub fn configs(db: &Connection, id: Option<i64>) -> Result<Vec<Value>> {
    let mut all = store::rows(
        db,
        &format!(
            "{LIST} WHERE (?1 IS NULL OR c.id=?1) ORDER BY coalesce(g.name,''),c.sort_order,c.id"
        ),
        [id],
    )?;
    for c in &mut all {
        for path in [
            "/ssh/enabled",
            "/ssl/enabled",
            "/ssl/rejectUnauthorized",
            "/savePassword",
        ] {
            if let Some(v) = c.pointer_mut(path) {
                *v = json!(v.as_i64() == Some(1))
            }
        }
        c["open"] = json!(false);
        c["connected"] = json!(false);
        c["databases"] = json!([]);
    }
    Ok(all)
}
pub fn config(db: &Connection, id: i64) -> Result<Value> {
    configs(db, Some(id))?.pop().context("连接不存在")
}

pub fn list(state: &Backend, only: Option<i64>) -> Result<Value> {
    let mut all = configs(&*lock(&state.db)?, only)?;
    let live = lock(&state.open)?;
    for c in &mut all {
        c["queryDriver"] = json!(drivers::supported(text(c, "engine")));
        let key = c["id"].as_i64().context("连接标识错误")?;
        if let Some(names) = live.get(&key) {
            c["open"] = json!(true);
            c["connected"] = json!(true);
            c["databases"] =
                Value::Array(names.iter().map(|n| engine::empty_database(n)).collect());
        }
    }
    Ok(if only.is_some() {
        all.pop().unwrap_or(Value::Null)
    } else {
        Value::Array(all)
    })
}
fn account(db: &Connection, key: i64) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT account FROM nexora_credentials WHERE connection_id=?",
            [key],
            |r| r.get(0),
        )
        .optional()?)
}
fn entry(account: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("com.nexora.desktop", account)?)
}

fn endpoint(c: &Value) -> Value {
    json!([
        c["engine"],
        c["host"],
        c["port"],
        c["username"],
        c["ssh"]["host"],
        c["ssh"]["port"],
        c["ssh"]["username"],
        c["ssh"]["authType"],
        c["ssh"]["privateKeyPath"],
        c["ssh"]["enabled"],
        c["ssl"]
    ])
}

fn secrets(c: &Value) -> Value {
    json!({"password":text(c,"password"),"sshPassword":text(&c["ssh"],"password"),"passphrase":text(&c["ssh"],"passphrase")})
}
fn has_secrets(value: &Value) -> bool {
    ["password", "sshPassword", "passphrase"]
        .iter()
        .any(|k| !text(value, k).is_empty())
}
fn previous(state: &Backend, key: i64, account: Option<&str>) -> Result<Value> {
    if let Some(value) = lock(&state.secrets)?.get(&key) {
        return Ok(value.clone());
    }
    if let Some(account) = account {
        return Ok(serde_json::from_str(
            &entry(account)?
                .get_password()
                .context("无法读取系统凭据，请在连接编辑页重新输入密码")?,
        )?);
    }
    Ok(json!({}))
}
fn fill(c: &mut Value, old: &Value) {
    if text(c, "password").is_empty() {
        c["password"] = old["password"].clone()
    }
    if c["ssh"].is_object() {
        if text(&c["ssh"], "password").is_empty() {
            c["ssh"]["password"] = old["sshPassword"].clone()
        }
        if text(&c["ssh"], "passphrase").is_empty() {
            c["ssh"]["passphrase"] = old["passphrase"].clone()
        }
    }
}
// 仅对相同连接端点复用会话或系统钥匙串中的凭据，列表不返回明文。
pub fn credentials(state: &Backend, key: i64, overrides: Option<&Value>) -> Result<Value> {
    let (mut c, saved_account) = {
        let db = lock(&state.db)?;
        (config(&db, key)?, account(&db, key)?)
    };
    if let Some(form) = overrides.filter(|v| v.get("engine").is_some()) {
        if endpoint(form) != endpoint(&c) {
            return Ok(form.clone());
        }
        c = form.clone();
    }
    c["preferences"] = state.options(key)?;
    fill(&mut c, &previous(state, key, saved_account.as_deref())?);
    Ok(c)
}

pub fn write(db: &Connection, form: &Value, key: Option<i64>) -> Result<i64> {
    let group = form["groupId"].as_i64();
    let name = required(form, "name")?.trim();
    let engine = required(form, "engine")?;
    store::check_group(db, group, engine)?;
    let host = required(form, "host")?.trim();
    let port = form["port"].as_u64().unwrap_or(0);
    ensure!(
        matches!(engine, "SQLite" | "DuckDB") || (1..=65535).contains(&port),
        "端口无效"
    );
    let ssh = &form["ssh"];
    let ssl = &form["ssl"];
    let key = match key {
        Some(id) => id,
        None => {
            db.execute(
                "INSERT INTO saved_connections(name,engine,host,port,username) VALUES(?,?,?,?,?)",
                params![name, engine, host, port, text(form, "username")],
            )?;
            db.last_insert_rowid()
        }
    };
    db.execute("UPDATE saved_connections SET name=?,engine=?,host=?,port=?,username=?,database_name=?,color=?,group_id=?,
     environment=coalesce(?,environment),ssh_enabled=?,ssh_host=?,ssh_port=?,ssh_username=?,ssh_auth_type=?,ssh_private_key_path=?,
     ssl_enabled=?,ssl_reject_unauthorized=?,ssl_ca_path=?,ssl_cert_path=?,ssl_key_path=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
     params![name,engine,host,port,text(form,"username"),text(form,"defaultDatabase"),text(form,"color"),group,form["environment"].as_str(),
        ssh["enabled"]==true,text(ssh,"host"),ssh["port"].as_u64().unwrap_or(22),text(ssh,"username"),ssh["authType"].as_str().unwrap_or("password"),text(ssh,"privateKeyPath"),
        ssl["enabled"]==true,ssl["rejectUnauthorized"]!=false,text(ssl,"caPath"),text(ssl,"certPath"),text(ssl,"keyPath"),key])?;
    Ok(key)
}

pub fn save(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    let mut db = lock(&state.db)?;
    let tx = db.transaction()?;
    let key = match cmd {
        "connections_create" => None,
        "connections_update" => Some(i["id"].as_i64().context("缺少连接标识")?),
        _ => Some(id(i)?),
    };
    let old = key.map(|k| config(&tx, k)).transpose()?;
    if cmd == "connections_duplicate" {
        let mut form = old.context("连接不存在")?;
        let base = required(&form, "name")?.to_string();
        for n in 1.. {
            let title = format!("{base} 副本 {n}");
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM saved_connections WHERE name=?)",
                [&title],
                |r| r.get::<_, bool>(0),
            )? {
                form["name"] = json!(title);
                break;
            }
        }
        let key = write(&tx, &form, None)?;
        tx.commit()?;
        return Ok(json!({"success":true,"connectionId":key}));
    }
    let old_account = key.map(|k| account(&tx, k)).transpose()?.flatten();
    if cmd == "connections_delete" {
        let key = id(i)?;
        ensure!(
            tx.execute(
                "DELETE FROM saved_connections WHERE id=? AND name=?",
                params![key, required(i, "name")?]
            )? == 1,
            "连接已变化，请刷新"
        );
        tx.commit()?;
        drop(db);
        state.close(key)?;
        lock(&state.secrets)?.remove(&key);
        if let Some(account) = old_account {
            let _ = entry(&account).and_then(|e| Ok(e.delete_credential()?));
        }
        return Ok(ok());
    }
    let mut form = i.clone();
    let same = old.as_ref().is_some_and(|c| endpoint(c) == endpoint(i));
    let keep = same
        && !has_secrets(&secrets(i))
        && old
            .as_ref()
            .is_some_and(|c| c["savePassword"] == i["savePassword"]);
    let key = write(&tx, &form, key)?;
    if keep {
        tx.commit()?;
        drop(db);
        state.close(key)?;
        return Ok(json!({"success":true,"connectionId":key}));
    }
    if same
        && ((!has_secrets(&secrets(i)) && i["savePassword"] == true)
            || (has_secrets(&secrets(i))
                && form["ssh"]["enabled"] == true
                && form["engine"] != "SSH"))
    {
        fill(&mut form, &previous(state, key, old_account.as_deref())?);
    }
    let secret = secrets(&form);
    ensure!(
        i["savePassword"] != true || has_secrets(&secret),
        "请先输入密码或私钥口令，再保存到系统凭据库"
    );
    let persist = i["savePassword"] == true;
    tx.execute(
        "DELETE FROM nexora_credentials WHERE connection_id=?",
        [key],
    )?;
    tx.execute(
        "UPDATE saved_connections SET save_password=? WHERE id=?",
        params![persist, key],
    )?;
    let next = uuid::Uuid::new_v4().to_string();
    if persist {
        tx.execute(
            "INSERT INTO nexora_credentials(connection_id,account) VALUES(?,?)",
            params![key, next],
        )?;
        entry(&next)?
            .set_password(&secret.to_string())
            .context("系统凭据库写入失败，未保存连接")?;
    }
    if let Err(err) = tx.commit() {
        if persist {
            let _ = entry(&next).and_then(|e| Ok(e.delete_credential()?));
        }
        return Err(err.into());
    }
    let mut memory = lock(&state.secrets)?;
    memory.remove(&key);
    if !persist && has_secrets(&secret) {
        memory.insert(key, secret);
    }
    drop(memory);
    drop(db);
    state.close(key)?;
    if let Some(account) = old_account {
        let _ = entry(&account).and_then(|e| Ok(e.delete_credential()?));
    }
    Ok(json!({"success":true,"connectionId":key}))
}
