import { action, change } from './client.js'

export const designer = {
  getDefinition: (connectionId, databaseName, tableName, schemaName) =>
    action('designer_get_definition', { connectionId, databaseName, tableName, schemaName }),
  getDesign: (connectionId, databaseName, tableName, schemaName) =>
    action('designer_get_design', { connectionId, databaseName, tableName, schemaName }),
  planDesign: (input) => action('designer_plan_design', input),
  applyDesign: (input) => change('designer_apply_design', input)
}
