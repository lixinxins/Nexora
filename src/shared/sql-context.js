/** 忽略语句前的注释，识别需要保留连接上下文的 USE 语句。 */
export const isDatabaseSwitchSql = (sql) => {
  const statement = sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '')
  return /^USE\s+/i.test(statement)
}
/** 用于执行后的元数据刷新，不用于决定 SQL 是否允许执行。 */
export const changesDatabaseStructure = (sql) =>
  /\b(?:create|drop|alter|rename|truncate)\s+(?:temporary\s+)?(?:table|database|schema)\b/i.test(sql)
