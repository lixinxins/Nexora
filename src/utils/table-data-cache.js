import { backend } from '@/services/backend'
import { cachedRequest, invalidateCachePrefix } from './request-cache'
export const TABLE_DATA_CACHE_TTL_MS = 15_000
export const tableDataCacheKey = (connectionId, databaseName, tableName, limit, offset, filter, schemaName) =>
  `table-data:${connectionId}|${databaseName}|${tableName}|${JSON.stringify(schemaName ?? null)}|${limit}|${offset}|${JSON.stringify(filter ?? null)}`
export async function readTableDataCached(
  connectionId,
  databaseName,
  tableName,
  limit,
  offset,
  filter,
  options,
  schemaName
) {
  return cachedRequest(
    tableDataCacheKey(connectionId, databaseName, tableName, limit, offset, filter, schemaName),
    () => backend.tables.readData(connectionId, databaseName, tableName, limit, offset, filter, schemaName),
    { ttlMs: TABLE_DATA_CACHE_TTL_MS, force: options?.force }
  )
}
/** 行编辑/删除等写操作后调用，使该表的全部分页缓存失效 */
export function invalidateTableDataCache(connectionId, databaseName, tableName) {
  invalidateCachePrefix(`table-data:${connectionId}|${databaseName}|${tableName}|`)
}
