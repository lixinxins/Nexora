import { action, change } from './client.js'

export const transfer = {
  decide: (taskId, decision, options) => action('transfer_cancel', { taskId, decision, ...options }),
  cancel: (taskId) => action('transfer_cancel', { taskId }),
  transferDataPage: (input) => change('transfer_data_page', input),
  previewImport: (connectionId, databaseName, tableName, filePath, schemaName) =>
    action('transfer_preview_import', { connectionId, databaseName, tableName, filePath, schemaName }),
  executeImport: (input) => change('transfer_execute_import', input),
  exportCustomData: (input) => action('transfer_export_custom_data', input)
}
