import { action, change, listeners } from './client.js'

const progress = listeners()

export const databases = {
  listCharsets: (connectionId) => action('databases_list_charsets', { connectionId }),
  create: (input) => change('databases_create', input),
  update: (input) => change('databases_update', input),
  delete: (connectionId, databaseName) => change('databases_delete', { connectionId, databaseName }),
  previewExportSql: (connectionId, databaseName, tableName, includeData, maxRowsPerTable = 50, schemaName) =>
    action('databases_preview_export_sql', {
      connectionId,
      databaseName,
      tableName,
      includeData,
      maxRowsPerTable,
      schemaName
    }),
  exportSql: (connectionId, databaseName, tableName, includeData, schemaName, tableNames) =>
    action(
      'databases_export_sql',
      { connectionId, databaseName, tableName, includeData, schemaName, tableNames },
      progress.emit
    ),
  onExportSqlProgress: progress.subscribe
}

export const sidebar = {
  reconnect: (input) => change('sidebar_reconnect', input),
  deleteObject: (input) => change('sidebar_delete_object', input),
  definition: (input) => action('sidebar_definition', input),
  exportData: (input) => action('sidebar_export_data', input),
  importData: (input) => change('sidebar_import_data', input),
  runSqlFile: (input) => change('sidebar_run_sql_file', input),
  maintain: (input) => change('sidebar_maintain', input),
  objectAction: (input) => change('sidebar_object_action', input)
}
