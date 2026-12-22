import { quoteIdentifier, sqlLiteral, nullSafeCondition, tableReference } from '@/shared/engine-capabilities'
export const sqlIdentifier = (value, engine = 'MySQL') => quoteIdentifier(engine, value)
export const sqlValue = (value, engine = 'MySQL') => sqlLiteral(engine, value)
/**
 * 将 ISO 日期时间字符串格式化为 zh-CN 本地化显示
 * 格式：YYYY-MM-DD HH:mm:ss（24 小时制），解析失败时返回 '--'。
 * @param iso - ISO 8601 日期时间字符串
 * @returns 格式化后的日期时间字符串
 */
export const formatDateTime = (iso) => {
  if (!iso) return '--'
  try {
    return new Date(iso)
      .toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      })
      .replaceAll('/', '-')
  } catch {
    return '--'
  }
}
/**
 * 将毫秒耗时格式化为秒级字符串（保留 6 位小数）
 * @param ms - 毫秒数
 * @returns 格式化后的耗时字符串，如 "0.001234s"
 */
export const formatDurationSeconds = (ms) => `${((ms ?? 0) / 1000).toFixed(6)}s`
/**
 * 根据行数据生成 INSERT INTO SQL 语句
 * @param databaseName - 数据库名
 * @param tableName - 表名
 * @param columns - 列信息（sourceName 为实际字段名，resultName 为行数据中的键名）
 * @param row - 行数据，键为 resultName，值为字段值
 * @returns 完整的 INSERT SQL 语句
 */
export const buildInsertSql = (databaseName, tableName, columns, row, engine, schemaName, username) => {
  return `INSERT INTO ${tableReference(engine, databaseName, tableName, schemaName, username)} (${columns.map((column) => sqlIdentifier(column.sourceName, engine)).join(', ')}) VALUES (${columns.map((column) => sqlValue(row[column.resultName], engine)).join(', ')});`
}
/**
 * 根据行数据和变更列生成 UPDATE SQL 语句
 * 按值生成 IS NULL 或等值条件，确保 NULL 值也能正确匹配。
 * @param databaseName - 数据库名
 * @param tableName - 表名
 * @param changedColumns - 被修改的列信息
 * @param primaryKeys - 主键列信息，用于定位行
 * @param row - 行数据，键为 resultName，值为字段值
 * @returns 完整的 UPDATE SQL 语句
 */
export const buildUpdateSql = (
  databaseName,
  tableName,
  changedColumns,
  primaryKeys,
  row,
  engine,
  schemaName,
  username
) => {
  return `UPDATE ${tableReference(engine, databaseName, tableName, schemaName, username)} SET ${changedColumns.map((column) => `${sqlIdentifier(column.sourceName, engine)} = ${sqlValue(row[column.resultName], engine)}`).join(', ')} WHERE ${primaryKeys.map((column) => nullSafeCondition(engine, column.sourceName, row[column.resultName])).join(' AND ')};`
}
