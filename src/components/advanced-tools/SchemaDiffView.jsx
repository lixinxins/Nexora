import { backend } from '@/services/backend'
import ComparisonView from './ComparisonView'

async function columns(db, name) {
  const definition = await backend.tables.getDefinition(Number(db.connectionId), db.databaseName, name, db.schemaName)
  if (!definition.success) throw Error(definition.message || '结构对比失败')
  return new Map(
    (definition.columns ?? []).map((column) => [
      column.name,
      [column.typeDefinition || column.type, column.notNull && 'NOT NULL', column.primaryKey && 'PK']
        .filter(Boolean)
        .join(' ')
    ])
  )
}

function compareNames(left, right, getLabel) {
  return Array.from(new Set([...left.keys(), ...right.keys()]), (name) => ({
    object: getLabel(name),
    source: left.get(name) ?? '不存在',
    target: right.get(name) ?? '不存在',
    status: !left.has(name)
      ? 'added'
      : !right.has(name)
        ? 'removed'
        : left.get(name) === right.get(name)
          ? 'same'
          : 'changed'
  }))
}

function indexes(table) {
  return new Map((table.indexes ?? []).map((index) => [typeof index === 'string' ? index : index.name, '存在']))
}

async function compareSchema(source, target, _keyColumn, loadTables) {
  async function readTables(db) {
    const tables = await loadTables(Number(db.connectionId), db.databaseName, db.schemaName)
    return new Map(tables.map((table) => [table.name, table]))
  }
  const [left, right] = await Promise.all([readTables(source), readTables(target)])
  const results = []
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    if (!left.has(name) || !right.has(name)) {
      results.push({
        object: '表 ' + name,
        source: left.has(name) ? '存在' : '不存在',
        target: right.has(name) ? '存在' : '不存在',
        status: left.has(name) ? 'removed' : 'added'
      })
      continue
    }
    const [a, b] = await Promise.all([columns(source, name), columns(target, name)])
    results.push(...compareNames(a, b, (column) => name + '.' + column))
    results.push(
      ...compareNames(indexes(left.get(name)), indexes(right.get(name)), (index) => name + ' · 索引 ' + index)
    )
  }
  return results
}

export default function SchemaDiffView(tools) {
  return <ComparisonView tools={tools} compare={compareSchema} />
}
