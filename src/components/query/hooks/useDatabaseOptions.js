/**
 * 从单个连接派生数据库下拉选项 hook
 * 用于查询页二级级联选择器：先选连接，再选数据库。
 */
import { useMemo } from 'react'
/**
 * 从单个连接派生数据库下拉选项
 * @param connection - 选中的数据库连接（可为 null）
 * @returns 该连接的数据库选项数组，value 为数据库名
 */
export function useDatabaseOptions(connection) {
  return useMemo(() => {
    if (!connection) return []
    return connection.databases.map((database) => ({
      value: database.name,
      label: database.name,
      keywords: `${connection.engine} ${database.name}`
    }))
  }, [connection])
}
