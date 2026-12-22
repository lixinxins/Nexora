import { action, change, request } from './client.js'

export const connections = {
  list: () => request('connections_list'),
  getOne: (connectionId) => request('connections_get_one', { connectionId }),
  readDatabaseDetail: (connectionId, databaseName) =>
    request('connections_read_database_detail', { connectionId, databaseName }),
  create: (input) => change('connections_create', input),
  update: (input) => change('connections_update', input),
  test: (input) => action('connections_test', input),
  testUpdate: (input) => action('connections_test_update', input),
  duplicate: (connectionId) => change('connections_duplicate', { connectionId }),
  delete: (connectionId, name) => change('connections_delete', { connectionId, name }),
  open: (connectionId) => change('connections_open', { connectionId }),
  close: (connectionId) => change('connections_close', { connectionId }),
  updateSortOrders: (orders) => action('connections_update_sort_orders', { orders }),
  updateColor: (connectionId, color) => action('connections_update_color', { connectionId, color }),
  updateEnvironment: (connectionId, environment) =>
    action('connections_update_environment', { connectionId, environment }),

  listGroups: () => request('connections_list_groups'),
  createGroup: (name, category = 'database') => action('connections_create_group', { name, category }),
  renameGroup: (groupId, name) => action('connections_rename_group', { groupId, name }),
  deleteGroup: (groupId) => action('connections_delete_group', { groupId }),
  setGroup: (connectionId, groupId) => action('connections_set_group', { connectionId, groupId }),
  updateGroupMembers: (groupId, added, removed) =>
    action('connections_update_group_members', { groupId, added, removed }),

  getProcessList: (connectionId) => action('connections_get_process_list', { connectionId }),
  killProcess: (connectionId, processId) => action('connections_kill_process', { connectionId, processId }),
  selectSqliteFile: (engine) => request('connections_select_sqlite_file', { engine }),
  selectSecurityFile: (kind) => request('connections_select_security_file', { kind }),
  readImportConfigFile: () => action('connections_read_import_config_file'),
  importConfig: (input) => change('connections_import_config', input),
  exportConfig: (input) => action('connections_export_config', input),
  previewSqlFile: (connectionId, databaseName) =>
    action('connections_preview_sql_file', { connectionId, databaseName }),
  executeSqlFile: (input) => change('connections_execute_sql_file', input)
}
