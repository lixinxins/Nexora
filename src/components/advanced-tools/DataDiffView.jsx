import { getPreference } from '../../stores/usePreferences'
import { readTableDataCached } from '../../utils/table-data-cache'
import ComparisonView from './ComparisonView'

async function readRows(db, keyColumn) {
  const result = await readTableDataCached(
    Number(db.connectionId),
    db.databaseName,
    db.tableName,
    getPreference('compareLimit'),
    0, undefined, { force: true }, db.schemaName
  )
  if (!result.success) throw Error(result.message)
  if (result.totalRows > result.rows.length || result.hasNext)
    throw Error('数据超过对比上限（' + result.rows.length + ' 行），为避免误判已停止。请提高设置中的对比上限。')
  const rows = new Map()
  for (const row of result.rows ?? []) {
    const key = row[keyColumn]
    if (key == null || rows.has(String(key))) throw Error('对比键含空值或重复值，请选择其他唯一字段')
    // 同一条记录的字段顺序不同不算数据变更。
    const sorted = Object.fromEntries(
      Object.keys(row)
        .sort()
        .map((name) => [name, row[name]])
    )
    rows.set(String(key), JSON.stringify(sorted))
  }
  return rows
}

async function compareData(source, target, keyColumn) {
  const [left, right] = await Promise.all([readRows(source, keyColumn), readRows(target, keyColumn)])
  const keys = new Set([...left.keys(), ...right.keys()])
  return Array.from(keys, (key) => ({
    object: keyColumn + '=' + key,
    source: left.get(key) ?? '不存在',
    target: right.get(key) ?? '不存在',
    status: !left.has(key)
      ? 'added'
      : !right.has(key)
        ? 'removed'
        : left.get(key) === right.get(key)
          ? 'same'
          : 'changed'
  }))
}

export default function DataDiffView(tools) {
  return <ComparisonView tools={tools} compare={compareData} />
}
