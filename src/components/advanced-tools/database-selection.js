export function resolveToolDatabase({ databasesByConnection, tablesByDbKey }, selection) {
  const { connectionId, databaseName } = selection
  const databases = databasesByConnection[connectionId] ?? []
  const database = databases.find((db) => db.name === databaseName)
  const schemas = database?.schemas ?? []
  const schema =
    schemas.find((s) => s.name === selection.schemaName) ??
    (selection.schemaName ? null : (schemas.find((s) => s.name === 'public') ?? schemas[0]))
  const tables = schema
    ? schema.tables
    : database
      ? (tablesByDbKey[connectionId + '\0' + databaseName] ?? [])
      : []
  return { databases, database, schemas, schemaName: schema?.name, tables }
}
