import { action, change } from './client.js'

export const tables = {
  statistics: (input) => action('tables_statistics', input),
  browse: (input) => action('tables_browse', input),
  countPage: (input) => action('tables_count_page', input),
  readCells: (token, indices, columns, options) => action('tables_read_cells', { token, indices, columns, ...options }),
  rebasePage: (token, conflicts) => action('tables_rebase_page', { token, conflicts }),
  releasePage: (token) => action('tables_release_page', { token }),
  stageText: (input) => action('tables_stage_text', input),
  changePage: (input) => (input.preview ? action : change)('tables_change_page', input),
  readData: (connectionId, databaseName, tableName, limit, offset, filter, schemaName) =>
    action('tables_read_data', { connectionId, databaseName, tableName, limit, offset, filter, schemaName }),
  changeTables: (input) => change('tables_change_tables', input),
  updateRows: (input) => change('tables_update_rows', input),
  updateRow: (input) => change('tables_update_row', input),
  deleteRow: (input) => change('tables_delete_row', input),
  create: (input) => change('tables_create', input),
  copy: (input) => change('tables_copy', input),
  rename: (input) => change('tables_rename', input),
  delete: (connectionId, databaseName, tableName, schemaName) =>
    change('tables_delete', { connectionId, databaseName, tableName, schemaName }),
  truncate: (connectionId, databaseName, tableName, schemaName) =>
    change('tables_truncate', { connectionId, databaseName, tableName, schemaName })
}
