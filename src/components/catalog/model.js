import { isMysqlFamily } from '../../shared/engine-capabilities.js'

export const sizeKeys = ['dataSize', 'indexSize', 'totalSize']
const metrics = {
  columns: ['字段', 66], indexes: ['索引', 66], primary: ['主键', 108], rows: ['行数', 102],
  dataSize: ['数据大小', 98], indexSize: ['索引大小', 98], totalSize: ['总大小', 102],
  comment: ['表注释', 195], triggers: ['触发器', 82], foreignKeys: ['外键', 70],
  schemaName: ['Schema', 104], owner: ['所有者', 110], engine: ['存储引擎', 120],
  charset: ['字符集', 110], collation: ['排序规则', 178], autoIncrement: ['自增值', 105],
  created: ['创建时间', 172], updated: ['更新时间', 172], analyzed: ['最后分析', 182], vacuumed: ['最后清理', 182],
  seqScan: ['顺序扫描'], idxScan: ['索引扫描'], inserted: ['插入行数'], updatedRows: ['更新行数'],
  deleted: ['删除行数'], live: ['估算有效行'], dead: ['估算死元组'], keyType: ['键类型'], ttl: ['剩余有效期']
}
export const labelFor = k => metrics[k]?.[0] || k
export const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value)
export const objectLabel = engine => engine === 'Redis' ? '键' : engine === 'MongoDB' ? '集合' : '表'
export function catalogColumns(engine, driver) {
  const name = { key: 'name', label: objectLabel(engine) + '名称', width: 226 }
  if (['Redis', 'MongoDB'].includes(engine)) return [name]
  const pg = ['PostgreSQL','人大金仓'].includes(engine)
  const mysql = isMysqlFamily(engine)
  const defaults = [
    ...(!driver || ['ClickHouse', 'DuckDB'].includes(engine) ? ['comment'] : []),
    'columns', ...(!driver || ['DuckDB', 'SQL Server'].includes(engine) ? ['primary'] : []),
    ...(!driver || ['DuckDB', 'SQL Server'].includes(engine) ? ['indexes'] : []),
    'rows', ...(!driver ? sizeKeys : ['ClickHouse','SQL Server'].includes(engine) ? ['totalSize'] : [])
  ]
  const optional = [
    ...(!driver ? ['foreignKeys', 'triggers'] : []),
    ...(mysql ? ['engine','charset','collation','autoIncrement','created','updated'] : []),
    ...(pg ? ['schemaName','owner','analyzed','vacuumed'] : []),
    ...(engine === 'SQL Server' ? ['schemaName','created'] : []),
    ...(engine === '达梦' ? ['owner','analyzed'] : []),
    ...(engine === 'ClickHouse' ? ['engine'] : [])
  ]
  return [name, ...[...defaults, ...optional].map(key => ({
    key, label: labelFor(key), width: metrics[key][1], optional: optional.includes(key),
    numeric: [...sizeKeys,'rows','columns','indexes','triggers','foreignKeys','autoIncrement'].includes(key)
  }))]
}

export function formatBytes(value) {
  if (value == null) return '—'
  const unit = Math.min(5, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)))
  return Number((value / 1024 ** unit).toFixed(2)) + ' ' + ['B','KB','MB','GB','TB','PB'][unit]
}
export function formatValue(key, value, exact = false) {
  if (value == null || value === '') return '—'
  if (sizeKeys.includes(key)) return formatBytes(value)
  if (key === 'ttl') return value === -1 ? '永久' : value + ' 秒'
  if (key === 'rows') return (exact ? '' : '≈ ') + value.toLocaleString('zh-CN')
  return typeof value === 'number' ? value.toLocaleString('zh-CN') : String(value)
}
export function sumKnown(rows, key) {
  if (!rows.length || rows.some(row => row[key] == null)) return null
  return rows.reduce((sum, row) => sum + row[key], 0)
}
export function catalogRows(tables, meta, exact, driver, scope) {
  const stats = new Map(meta.stats?.map(s => [s.name, s]))
  const columns = new Map()
  for (const field of meta.columns || []) {
    if (!columns.has(field.table)) columns.set(field.table, [])
    columns.get(field.table).push(field)
  }
  const outgoing = new Map(), incoming = new Map()
  for (const rel of meta.relations || []) {
    for (const [key, map] of [['from', outgoing], ['to', incoming]]) {
      if (rel[key + 'Schema'] !== scope) continue
      if (!map.has(rel[key])) map.set(rel[key], [])
      map.get(rel[key]).push(rel)
    }
  }
  return tables.map(table => {
    const { name } = table
    const stat = stats.get(name) || {}
    const fields = columns.get(name) || table.columns || []
    const pk = fields.filter(f => f.primary === true || f.primary === 1 || f.isPrimaryKey || f.primaryKey).map(f => f.name)
    const row = {
      ...stat, name, table, fields, schemaName: table.schemaName, comment: stat.comment ?? (driver ? null : table.comment),
      engine: stat.engine || table.engine, columns: fields.length || null,
      primary: !fields.length || (driver && fields[0].primary == null) ? null : pk.join(', '),
      indexes: driver ? number(stat.indexes) : table.indexes?.length,
      triggers: driver ? null : table.triggers?.length,
      outgoing: outgoing.get(name) || [], incoming: incoming.get(name) || [],
      foreignKeys: meta.relations ? outgoing.get(name)?.length || 0 : meta.local ? table.foreignKeys?.length : null,
      rows: exact.get(name) ?? number(stat.rows), exact: exact.has(name)
    }
    for (const key of sizeKeys) row[key] = number(stat[key])
    return row
  })
}

export function searchRows(rows, search, mode) {
  const term = search.trim().toLowerCase()
  if (!term) return rows
  return rows.filter(r => {
    if (mode === 'prefix') return r.name.toLowerCase().startsWith(term)
    if (mode !== 'field' && (r.name.toLowerCase().includes(term) || r.comment?.toLowerCase().includes(term))) return true
    return r.fields.some(f => f.name.toLowerCase().includes(term))
  })
}
export function filterOptions(rows, keys, threshold) {
  const items = [['all','全部',() => true]]
  if (keys.has('rows')) items.push(['data','有数据',r => r.rows > 0], ['empty','空表',r => r.rows === 0])
  if (keys.has('primary')) items.push(['noPK','无主键',r => r.primary === ''])
  if (keys.has('indexes')) items.push(['noIndex','无索引',r => r.indexes === 0])
  if (keys.has('comment')) items.push(['noComment','无表注释',r => r.comment != null && !r.comment.trim()],
    ['noFieldComment','字段缺注释',r => r.fields.some(f => f.comment != null && !f.comment.trim())])
  if (keys.has('totalSize')) items.push(['large','大表',r => r.totalSize != null && r.totalSize >= threshold * 1048576])
  return items.map(([id,label,test]) => ({id,label,test,count:rows.filter(test).length}))
}
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function sortRows(rows, key, direction) {
  return rows.slice().sort((a,b) => {
    const left = a[key], right = b[key]
    if (left == null || right == null) return Number(left == null) - Number(right == null)
    return direction * (typeof left === 'number' ? left - right : collator.compare(left, right))
  })
}
