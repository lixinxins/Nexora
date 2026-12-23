-- Nexora 新库只保存系统凭据引用，已有库沿用原表和连接 ID。
CREATE TABLE IF NOT EXISTS schema_version (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO schema_version (id, version) VALUES (1, 12);

CREATE TABLE IF NOT EXISTS connection_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'database',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS saved_connections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  username TEXT NOT NULL,
  database_name TEXT NOT NULL DEFAULT '',
  save_password INTEGER NOT NULL DEFAULT 0,
  is_open INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '',
  environment TEXT NOT NULL DEFAULT '',
  group_id INTEGER REFERENCES connection_groups(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  ssh_enabled INTEGER NOT NULL DEFAULT 0,
  ssh_host TEXT NOT NULL DEFAULT '',
  ssh_port INTEGER NOT NULL DEFAULT 22,
  ssh_username TEXT NOT NULL DEFAULT '',
  ssh_auth_type TEXT NOT NULL DEFAULT 'password',
  ssh_private_key_path TEXT NOT NULL DEFAULT '',
  ssl_enabled INTEGER NOT NULL DEFAULT 0,
  ssl_reject_unauthorized INTEGER NOT NULL DEFAULT 1,
  ssl_ca_path TEXT NOT NULL DEFAULT '',
  ssl_cert_path TEXT NOT NULL DEFAULT '',
  ssl_key_path TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS saved_connections_unique_name
  ON saved_connections(name);

CREATE TABLE IF NOT EXISTS saved_queries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER NOT NULL REFERENCES saved_connections(id) ON DELETE CASCADE,
  database_name TEXT NOT NULL,
  name TEXT NOT NULL,
  sql_text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS saved_queries_unique_name
  ON saved_queries(connection_id, database_name, name);

CREATE TABLE IF NOT EXISTS workspace_query_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  connection_id INTEGER REFERENCES saved_connections(id) ON DELETE SET NULL,
  connection_name TEXT NOT NULL DEFAULT '',
  engine TEXT NOT NULL DEFAULT '',
  database_name TEXT NOT NULL DEFAULT '',
  sql_text TEXT NOT NULL,
  success INTEGER NOT NULL DEFAULT 0,
  query_count INTEGER NOT NULL DEFAULT 1,
  affected_rows INTEGER,
  duration_ms INTEGER,
  error_message TEXT NOT NULL DEFAULT '',
  executed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS workspace_query_runs_executed_at
  ON workspace_query_runs(executed_at);
CREATE INDEX IF NOT EXISTS workspace_query_runs_connection
  ON workspace_query_runs(connection_id, database_name);

CREATE TABLE IF NOT EXISTS workspace_database_stats (
  connection_id INTEGER NOT NULL REFERENCES saved_connections(id) ON DELETE CASCADE,
  database_name TEXT NOT NULL,
  engine TEXT NOT NULL DEFAULT '',
  table_count INTEGER NOT NULL DEFAULT 0,
  view_count INTEGER NOT NULL DEFAULT 0,
  function_count INTEGER NOT NULL DEFAULT 0,
  procedure_count INTEGER NOT NULL DEFAULT 0,
  object_count INTEGER NOT NULL DEFAULT 0,
  estimated_data_bytes INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (connection_id, database_name)
);
CREATE TABLE IF NOT EXISTS nexora_credentials (
  connection_id INTEGER PRIMARY KEY REFERENCES saved_connections(id) ON DELETE CASCADE,
  account TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS nexora_history_page ON workspace_query_runs(connection_id,id DESC);
UPDATE saved_connections SET is_open=0 WHERE is_open<>0;

CREATE TABLE IF NOT EXISTS nexora_tools (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(kind,id)
);
CREATE TABLE IF NOT EXISTS nexora_transfer_logs (
  seq INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nexora_transfer_log_order ON nexora_transfer_logs(job_id,seq);
CREATE INDEX IF NOT EXISTS nexora_tools_history ON nexora_tools(kind,updated_at DESC);
UPDATE nexora_tools SET payload=json_set(payload,'$.status','interrupted','$.message','上次运行中断，请核对目标后再执行')
  WHERE kind='job' AND json_extract(payload,'$.status') IN ('running','queued','cancelling');


-- Local document library. Metadata scans never read the revision payload.
CREATE TABLE IF NOT EXISTS nx_documents (
 id TEXT PRIMARY KEY, meta TEXT NOT NULL, body TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS nx_library_settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS nx_document_fts USING fts5(id UNINDEXED, content, tokenize='trigram');
CREATE TABLE IF NOT EXISTS nx_document_files (token TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS nx_document_roots (token TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE);
