#![recursion_limit = "512"]
mod catalog;
mod commands;
mod connections;
mod designer;
mod drivers;
mod engine;
mod files;
mod library;
mod queries;
mod remote;
mod rdp;
mod ssh_files;
mod store;
mod table_stats;
mod tables;
mod tools;
mod transfer;

use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{Manager, ipc::Channel};

fn lock<T>(m: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    m.lock()
        .map_err(|_| anyhow::anyhow!("服务状态异常，请重新启动 Nexora"))
}
fn ok() -> Value {
    json!({"success":true,"message":"操作成功"})
}
fn text<'a>(i: &'a Value, k: &str) -> &'a str {
    i[k].as_str().unwrap_or("")
}
fn required<'a>(i: &'a Value, k: &str) -> Result<&'a str> {
    i[k].as_str()
        .filter(|v| !v.trim().is_empty() && !v.contains('\0'))
        .with_context(|| format!("缺少或无效的参数 {k}"))
}
fn array<'a>(i: &'a Value, k: &str) -> &'a [Value] {
    i[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
fn id(i: &Value) -> Result<i64> {
    i["connectionId"].as_i64().context("未指定连接")
}
type Map<K, T> = Mutex<HashMap<K, T>>;
struct Backend {
    transfer_plans: Mutex<std::collections::VecDeque<Arc<Value>>>,
    comparisons: Map<String, Arc<Mutex<tools::data::Comparison>>>,
    prefs: Mutex<Value>,
    db: Mutex<Connection>,
    secrets: Map<i64, Value>,
    open: Map<i64, Vec<String>>,
    drivers: Map<i64, Arc<Mutex<drivers::Driver>>>,
    local: Map<i64, Arc<Mutex<engine::Db>>>,
    shared: Map<String, Arc<Mutex<engine::Db>>>,
    sessions: Map<String, Arc<Mutex<queries::Session>>>,
    jobs: Map<String, Arc<queries::Job>>,
    cursors: Map<String, queries::Cursor>,
    pages: Map<String, Arc<tables::Page>>,
    decisions: Map<String, std::sync::mpsc::SyncSender<String>>,
    transfers: Map<String, Arc<std::sync::atomic::AtomicBool>>,
    desktops: Map<String, rdp::Desktop>,
    app_handle: std::sync::OnceLock<tauri::AppHandle>,
    terminals: Map<String, Arc<remote::Terminal>>,
    pending_ssh: Map<String,String>,
    exports: Map<String, files::Export>,
    assets: Mutex<std::collections::VecDeque<(String, std::path::PathBuf)>>,
}
impl Backend {
    fn new(db: Connection) -> Self {
        Self {
            transfer_plans: Mutex::default(),
            comparisons: Map::default(),
            prefs: Mutex::new(Value::Null),
            db: Mutex::new(db),
            secrets: Map::default(),
            open: Map::default(),
            drivers: Map::default(),
            local: Map::default(),
            shared: Map::default(),
            sessions: Map::default(),
            jobs: Map::default(),
            cursors: Map::default(),
            pages: Map::default(),
            decisions: Map::default(),
            transfers: Map::default(),
            desktops: Map::default(),
            app_handle:Default::default(),
            terminals: Map::default(),
            pending_ssh: Map::default(),
            exports: Map::default(),
            assets: Mutex::default(),
        }
    }
    fn options(&self, id: i64) -> Result<Value> {
        let prefs = lock(&self.prefs)?;
        let mut values = prefs["values"].clone();
        if let (Some(v), Some(opts)) = (
            values.as_object_mut(),
            prefs["overrides"][id.to_string()].as_object(),
        ) {
            v.extend(opts.clone());
        }
        Ok(values)
    }
    fn close(&self, key: i64) -> Result<()> {
        lock(&self.open)?.remove(&key);
        lock(&self.transfer_plans)?.retain(|plan| {
            !array(plan, "steps").iter().any(|step| {
                ["source", "target"]
                    .iter()
                    .any(|side| step[*side]["connectionId"].as_i64() == Some(key))
            })
        });
        lock(&self.comparisons)?.retain(|_, v| v.lock().is_ok_and(|c| !c.involves(key)));
        lock(&self.drivers)?.remove(&key);
        lock(&self.local)?.remove(&key);
        lock(&self.shared)?.retain(|k, _| !k.starts_with(&format!("{key}/")));
        lock(&self.sessions)?.retain(|_, s| s.lock().is_ok_and(|v| v.conn != key));
        lock(&self.cursors)?.retain(|_, s| s.conn != key);
        lock(&self.pages)?.retain(|_, p| p.conn != key);
        lock(&self.desktops)?.retain(|_,v| v.conn!=key);
        lock(&self.terminals)?.retain(|_, t| t.conn != key);
        Ok(())
    }
    fn client(&self, key: i64, name: &str, session: bool) -> Result<Arc<Mutex<engine::Db>>> {
        ensure!(lock(&self.open)?.contains_key(&key), "请先打开连接");
        let c = connections::credentials(self, key, None)?;
        if session {
            return Ok(Arc::new(Mutex::new(engine::connect(&c, name)?)));
        }
        if c["engine"] == "SQLite" {
            return lock(&self.local)?
                .get(&key)
                .cloned()
                .context("请重新打开数据库");
        }
        // 非会话请求按 (连接, 数据库) 复用连接，避免每条命令重复握手与认证
        let cache_key = format!("{key}/{name}");
        if let Some(db) = lock(&self.shared)?.get(&cache_key).cloned() {
            return Ok(db);
        }
        let db = Arc::new(Mutex::new(engine::connect(&c, name)?));
        lock(&self.shared)?.insert(cache_key, db.clone());
        Ok(db)
    }
    // 长任务（导入导出、迁移等）使用独立连接，避免长时间占用复用连接
    fn client_dedicated(&self, key: i64, name: &str) -> Result<Arc<Mutex<engine::Db>>> {
        ensure!(lock(&self.open)?.contains_key(&key), "请先打开连接");
        let c = connections::credentials(self, key, None)?;
        if c["engine"] == "SQLite" {
            return lock(&self.local)?
                .get(&key)
                .cloned()
                .context("请重新打开数据库");
        }
        Ok(Arc::new(Mutex::new(engine::connect(&c, name)?)))
    }
    // 命令失败后丢弃该连接缓存的连接，下次请求重新建连，避免坏连接一直复用
    fn invalidate_shared(&self, i: &Value) {
        let Some(key) = i["connectionId"].as_i64().or_else(|| i["id"].as_i64()) else {
            return;
        };
        let prefix = format!("{key}/");
        if let Ok(mut shared) = self.shared.lock() {
            shared.retain(|k, _| !k.starts_with(&prefix));
        }
    }
    fn dispatch(&self, cmd: &str, i: &Value, events: Option<Channel<Value>>) -> Result<Value> {
        if i["runtime"]["values"].is_object() {
            *lock(&self.prefs)? = i["runtime"].clone();
        }
        let driver_id = if cmd == "queries_run" {
            i["id"].as_i64()
        } else if matches!(
            cmd,
            "designer_get_definition"
                | "sidebar_export_data"
                | "transfer_export_custom_data"
                | "connections_read_database_detail"
                | "queries_execute"
                | "queries_begin_transaction"
                | "tables_statistics"
                | "tables_browse"
                | "tables_read_data"
                | "tables_count_page"
        ) {
            i["connectionId"].as_i64()
        } else {
            None
        };
        if let Some(key) = driver_id {
            let handle = lock(&self.drivers)?.get(&key).cloned();
            if let Some(handle) = handle {
                return drivers::dispatch(self, key, &mut *lock(&handle)?, cmd, i);
            }
        }
        match cmd {
            c if c.starts_with("tools_") => tools::dispatch(self, cmd, i, events),
            "connections_list" => connections::list(self, None),
            "connections_get_one" => connections::list(self, Some(id(i)?)),
            "connections_create"
            | "connections_update"
            | "connections_delete"
            | "connections_duplicate" => connections::save(self, cmd, i),
            "connections_test" | "connections_test_update" => engine::open(self, i, true),
            "connections_open" | "sidebar_reconnect" => engine::open(self, i, false),
            "connections_close" => {
                self.close(id(i)?)?;
                Ok(ok())
            }
            "connections_list_groups"
            | "connections_create_group"
            | "connections_delete_group"
            | "connections_rename_group"
            | "connections_set_group"
            | "connections_update_group_members"
            | "connections_update_color"
            | "connections_update_environment"
            | "connections_update_sort_orders" => store::groups(self, cmd, i),
            "queries_history"
            | "queries_clear_history"
            | "saved_queries_list"
            | "saved_queries_save"
            | "saved_queries_remove" => store::queries(self, cmd, i),
            "queries_run" => queries::run(self, i, events),
            "queries_execute" => queries::execute(self, i),
            "queries_begin_transaction"
            | "queries_commit_transaction"
            | "queries_rollback_transaction"
            | "queries_release_session"
            | "queries_cancel"
            | "queries_fetch_more"
            | "queries_close_cursor" => queries::control(self, cmd, i),
            "tables_read_cells"
            | "tables_stage_text"
            | "tables_change_page"
            | "tables_release_page"
            | "tables_rebase_page" => tables::page(self, cmd, i),
            "transfer_cancel" => {
                if matches!(text(i, "decision"), "retry" | "skip" | "reconfigure") {
                    let sender = lock(&self.decisions)?
                        .remove(required(i, "taskId")?)
                        .context("任务已结束等待")?;
                    sender
                        .try_send(text(i, "decision").to_owned())
                        .context("操作未送达")?;
                    return Ok(json!({"success":true,"accepted":true}));
                }
                if let Some(t) = lock(&self.transfers)?.get(required(i, "taskId")?) {
                    t.store(true, std::sync::atomic::Ordering::Release);
                    return Ok(json!({"success":true,"accepted":true}));
                }
                Ok(json!({"success":true,"accepted":false}))
            }
            "document_library" => library::dispatch(self, i),
            "transfer_data_page" => transfer::copy_page(self, i),
            "connections_import_config"
            | "connections_export_config"
            | "connections_read_import_config_file"
            | "connections_select_security_file"
            | "connections_select_sqlite_file"
            | "open_path"
            | "show_item_in_folder"
            | "export_chunk"
            | "save_text_file"
            | "documents_open"
            | "documents_preview"
            | "markdown_save"
            | "markdown_store_image"
            | "markdown_export"
            | "markdown_read_image" => files::dispatch(self, cmd, i),
            "workspace_get_stats" => store::stats(self, i),
            "preferences_check_update" => files::check_update(&self.options(0)?),
            c if c.starts_with("rdp_")=>rdp::dispatch(self,cmd,i,events),
            c if c.starts_with("ssh_") => {
                remote::dispatch(self, cmd, i, events)
            }
            _ => {
                let key = id(i)?;
                let name = if matches!(
                    cmd,
                    "databases_delete" | "databases_update" | "databases_create"
                ) {
                    ""
                } else {
                    text(i, "databaseName")
                };
                let client = self.client(key, name, false)?;
                let mut db = lock(&client)?;
                match cmd {
                    "connections_read_database_detail" => {
                        let detail = catalog::detail(&mut db, i)?;
                        drop(db);
                        let _ = store::record_metadata(self, key, &detail);
                        Ok(detail)
                    }
                    "connections_get_process_list" | "connections_kill_process" => {
                        catalog::processes(&mut db, cmd, i)
                    }
                    "tables_statistics" => table_stats::read(&mut db, i),
                    "tables_browse" | "tables_count_page" | "tables_read_data" => {
                        tables::browse(self, &mut db, cmd, i)
                    }
                    "designer_get_definition"
                    | "designer_get_design"
                    | "designer_plan_design"
                    | "designer_apply_design"
                    | "tables_create" => designer::dispatch(self, &mut db, cmd, i),
                    "tables_rename"
                    | "tables_truncate"
                    | "tables_delete"
                    | "tables_change_tables"
                    | "tables_copy"
                    | "sidebar_object_action"
                    | "sidebar_delete_object"
                    | "sidebar_definition"
                    | "sidebar_maintain"
                    | "databases_create"
                    | "databases_delete"
                    | "databases_update"
                    | "databases_list_charsets" => catalog::modify(self, &mut db, cmd, i),
                    _ => transfer::dispatch(self, &mut db, cmd, i, events),
                }
            }
        }
    }
}

async fn call(
    state: tauri::State<'_, Arc<Backend>>,
    cmd: &'static str,
    input: Value,
    events: Option<Channel<Value>>,
) -> Result<Value, String> {
    let backend = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = backend.dispatch(cmd, &input, events);
        if let Err(err) = &result {
            // 仅连接类错误才丢弃缓存连接，普通 SQL 错误保持复用
            let message = format!("{err:#}").to_lowercase();
            if ["connection", "连接", "closed", "broken", "reset", "timeout", "超时", "gone away"]
                .iter()
                .any(|word| message.contains(word))
            {
                backend.invalidate_shared(&input);
            }
        }
        result.map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

macro_rules! register {
    ($($cmd:ident),* ; $($stream:ident),*)=>{
        $(
            #[tauri::command]
            async fn $cmd(state:tauri::State<'_,Arc<Backend>>, input:Value)->Result<Value,String>{
                call(state,stringify!($cmd),input,None).await
            }
        )*
        $(
            #[tauri::command]
            async fn $stream(state:tauri::State<'_,Arc<Backend>>,input:Value,on_event:Channel<Value>)->Result<Value,String>{
                call(state,stringify!($stream),input,Some(on_event)).await
            }
        )*
        pub fn run(){
            tauri::Builder::default()
              .register_asynchronous_uri_scheme_protocol("nxdoc", |ctx,req,responder| {
                  let state=ctx.app_handle().state::<Arc<Backend>>().inner().clone();
                  tauri::async_runtime::spawn_blocking(move || {
                    let response=library::resource(&state,req).unwrap_or_else(|_| {
                        let mut response=tauri::http::Response::new(Vec::<u8>::new());
                        *response.status_mut()=tauri::http::StatusCode::NOT_FOUND;
                        response
                    });
                    responder.respond(response)
                  });
              })
              .setup(|app|{
                  let dir=app.path().app_data_dir()?;
                  let db=store::open(&dir).map_err(|e|std::io::Error::other(format!("本地数据库打开失败：{e:#}")))?;
                  let backend=Arc::new(Backend::new(db));
                  queries::start_cleanup(Arc::downgrade(&backend));
                  let _=backend.app_handle.set(app.handle().clone());
                  app.manage(backend);
                  Ok(())
              })
              .invoke_handler(tauri::generate_handler![commands::workspace_info,rdp::rdp_frame,$($cmd,)*$($stream),*])
              .run(tauri::generate_context!()).expect("无法启动 Nexora");
        }
    }
}
register!(
    connections_close,
    connections_create,
    connections_create_group,
    connections_delete,
    connections_delete_group,
    connections_duplicate,
    connections_execute_sql_file,
    connections_export_config,
    connections_get_one,
    connections_get_process_list,
    connections_import_config,
    connections_kill_process,
    connections_list,
    connections_list_groups,
    connections_open,
    connections_preview_sql_file,
    connections_read_database_detail,
    connections_read_import_config_file,
    connections_rename_group,
    connections_select_security_file,
    connections_select_sqlite_file,
    connections_set_group,
    connections_test,
    connections_test_update,
    connections_update,
    connections_update_color,
    connections_update_environment,
    connections_update_group_members,
    connections_update_sort_orders,
    databases_create,
    databases_delete,
    databases_list_charsets,
    databases_preview_export_sql,
    databases_update,
    designer_apply_design,
    designer_get_definition,
    designer_get_design,
    designer_plan_design,
    documents_open,
    document_library,
    documents_preview,
    markdown_store_image,
    markdown_export,
    markdown_read_image,
    markdown_save,
    open_path,
    preferences_check_update,
    queries_begin_transaction,
    queries_cancel,
    queries_clear_history,
    queries_close_cursor,
    queries_commit_transaction,
    queries_execute,
    queries_fetch_more,
    queries_history,
    queries_release_session,
    queries_rollback_transaction,
    queries_update_row,
    rdp_input,
    rdp_files,
    rdp_disconnect,
    export_chunk,
    save_text_file,
    saved_queries_list,
    saved_queries_remove,
    saved_queries_save,
    show_item_in_folder,
    sidebar_definition,
    sidebar_delete_object,
    sidebar_export_data,
    sidebar_import_data,
    sidebar_maintain,
    sidebar_object_action,
    sidebar_reconnect,
    sidebar_run_sql_file,
    ssh_cancel_file_transfer,
    ssh_delete_file,
    ssh_disconnect,
    ssh_download_file,
    ssh_get_server_info,
    ssh_list_files,
    ssh_file_action,
    ssh_upload_directory,
    ssh_open_file,
    ssh_rename_file,
    ssh_resize,
    ssh_upload_file_path,
    ssh_upload_files,
    ssh_write,
    tables_statistics,
    tables_browse,
    tables_stage_text,
    tables_change_page,
    tables_change_tables,
    tables_copy,
    tables_count_page,
    tables_create,
    tables_delete,
    tables_delete_row,
    tables_read_cells,
    tables_read_data,
    tables_rebase_page,
    tables_release_page,
    tables_rename,
    tables_truncate,
    tables_update_row,
    tables_update_rows,
    transfer_cancel,
    transfer_data_page,
    transfer_execute_import,
    transfer_export_custom_data,
    transfer_preview_import,
    tools_store, tools_save_image, tools_routine,
    workspace_get_stats;
    tools_job, tools_transfer_plan, tools_results,
    rdp_connect, ssh_connect, databases_export_sql, queries_run
);

#[cfg(test)]
mod integration {
    use super::*;
    #[test]
    fn duckdb_command_lifecycle() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let call = |cmd: &str, v: Value| state.dispatch(cmd, &v, None);
        let key = call(
            "connections_create",
            json!({
                "engine":"DuckDB","name":"test","host":":memory:","savePassword":false
            }),
        )?["connectionId"]
            .clone();
        let handle = json!({"connectionId":key});
        assert_eq!(
            call("connections_get_one", handle.clone())?["queryDriver"],
            true
        );
        call("connections_open", handle.clone())?;
        let sql = "SELECT i::INTEGER AS id FROM range(4) t(i) ORDER BY i";
        let req = json!({"jobId":"test","id":key,"session":"tab","database":"main","source":sql,
            "size":2, "readOnly":true, "parts":[{"kind":"SELECT","write":false,"sql":sql}]});
        let data = call("queries_run", req.clone())?;
        let first = &data["statementResults"][0];
        assert_eq!(first["rows"], json!([[0], [1]]));
        let next = call(
            "queries_fetch_more",
            json!({"connectionId":key,"databaseName":"main","cursorId":first["cursorId"]}),
        )?;
        assert_eq!(next["rows"], json!([[2], [3]]));
        assert_eq!(next["done"], true);
        assert_eq!(call("queries_history", handle.clone())?["total"], 1);
        let mut write = req.clone();
        write["parts"][0] =
            json!({"kind":"CREATE","write":true,"sql":"CREATE TABLE blocked(i INT)"});
        assert_eq!(call("queries_run", write)?["success"], false);
        call("connections_close", handle)?;
        assert!(call("queries_run", req).is_err());
        assert!(lock(&state.drivers)?.is_empty());
        Ok(())
    }

    #[test]
    fn sqlite_editor_and_transaction_scope() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let call = |cmd: &str, v: Value| state.dispatch(cmd, &v, None);
        let key = call(
            "connections_create",
            json!({"engine":"SQLite","name":"local","host":":memory:","savePassword":false}),
        )?["connectionId"]
            .clone();
        call("connections_open", json!({"connectionId":key}))?;
        let run = |sql: &str, kind: &str| {
            call(
                "queries_run",
                json!({"jobId":"job","id":key,"session":"tab","database":"main","source":sql,
               "parts":[{"kind":kind,"code":sql,"sql":sql}]}),
            )
        };
        assert_eq!(
            run(
                "CREATE TABLE book(id INTEGER PRIMARY KEY, title TEXT)",
                "CREATE"
            )?["success"],
            true
        );
        call(
            "queries_begin_transaction",
            json!({"connectionId":key,"sessionId":"tab","databaseName":"main"}),
        )?;
        let saved = run("SAVEPOINT part_one", "SAVEPOINT")?;
        assert_eq!(saved["transaction"]["savepoints"], json!(["part_one"]));
        run("INSERT INTO book VALUES(1,'book')", "INSERT")?;
        let result = run("SELECT * FROM book", "SELECT")?;
        let q = &result["statementResults"][0];
        assert_eq!(q["editable"]["table"], "book");
        assert_eq!(q["fields"][0]["primary"], true);
        assert!(
            run("SELECT b.* FROM book b JOIN book x ON x.id=b.id", "SELECT")?["statementResults"]
                [0]["editable"]
                .is_null()
        );
        assert_eq!(
            run("ROLLBACK TO part_one", "ROLLBACK")?["transaction"]["changes"],
            0
        );
        assert_eq!(
            run("RELEASE part_one", "RELEASE")?["transaction"]["savepoints"],
            json!([])
        );
        call("queries_commit_transaction", json!({"sessionId":"tab"}))?;
        assert_eq!(
            run("SELECT * FROM book", "SELECT")?["statementResults"][0]["rows"],
            json!([])
        );
        let sql = "WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<5200) INSERT INTO book SELECT n,'测试' FROM t";
        assert_eq!(run(sql, "INSERT")?["success"], true);
        let data = call(
            "tables_read_data",
            json!({"connectionId":key,"databaseName":"main","tableName":"book","limit":6000}),
        )?;
        assert_eq!(array(&data, "rows").len(), 5200);
        assert_eq!(data["hasNext"], false);
        let limited = call(
            "tables_read_data",
            json!({"connectionId":key,"databaseName":"main","tableName":"book","limit":100}),
        )?;
        assert_eq!(limited["hasNext"], true);
        assert_eq!(limited["totalRows"], 5200);
        call("connections_close", json!({"connectionId":key}))?;
        assert!(lock(&state.sessions)?.is_empty());
        Ok(())
    }
}
