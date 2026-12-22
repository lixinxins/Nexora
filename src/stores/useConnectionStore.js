import { approveTableLeave } from '../utils/table-guards'
import { isRemote } from '../utils/workspace-sections'
import { getPreference } from './usePreferences'
import { backend } from '@/services/backend'
import { create } from 'zustand'
import { cachedRequest, invalidateCache, invalidateCachePrefix } from '../utils/request-cache'
import { useDialogStore } from './useDialogStore'
export const useConnectionStore = create((set, get) => ({
  connections: [],
  connectionLatencies: {},
  connectionsLoading: true,
  connectionsError: null,
  groupsRefreshRequest: 0,
  actions: {
    setConnections: (connections) => set({ connections }),
    setConnectionLatency: (connectionId, latency) =>
      set((state) => {
        const next = { ...state.connectionLatencies }
        if (latency === null) delete next[connectionId]
        else next[connectionId] = latency
        return { connectionLatencies: next }
      }),
    setConnectionsLoading: (loading) => set({ connectionsLoading: loading }),
    setConnectionsError: (error) => set({ connectionsError: error }),
    setGroupsRefreshRequest: (updater) => {
      set((state) => ({
        groupsRefreshRequest: typeof updater === 'function' ? updater(state.groupsRefreshRequest) : updater
      }))
    },
    loadConnections: async () => {
      set({ connectionsLoading: true, connectionsError: null })
      try {
        // 并发去重：多个组件同时挂载/刷新时只发一次 IPC
        const loadedConnections = await cachedRequest('connections:list', () => backend.connections.list(), {
          ttlMs: 0
        })
        set({ connections: loadedConnections })
        return loadedConnections
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        set({ connectionsError: message })
        return get().connections
      } finally {
        set({ connectionsLoading: false })
      }
    },
    refreshConnection: async (connectionId) => {
      const updated = await backend.connections.getOne(connectionId)
      if (updated) {
        invalidateCachePrefix(`db-meta:${connectionId}:`)
        // 只合并连接配置，保留已加载的库表结构，避免刷新后侧栏表列表被清空
        set((state) => ({
          connections: state.connections.map((c) =>
            c.id === connectionId
              ? { ...updated, databases: c.databases?.length ? c.databases : updated.databases }
              : c
          )
        }))
      }
    },
    refreshDatabase: async (connectionId, databaseName) => {
      const conn = get().connections.find((c) => c.id === connectionId)
      if (!conn) return
      invalidateCache(`db-meta:${connectionId}:${databaseName}`)
      try {
        await get().actions.loadDatabaseMetadata(connectionId, databaseName)
      } catch (error) {
        set({ connectionsError: error.message || '刷新数据库失败' })
      }
    },
    refreshTable: async (connectionId, databaseName, tableName, schemaName) => {
      const conn = get().connections.find((c) => c.id === connectionId)
      if (!conn) return
      if (schemaName) {
        await get().actions.refreshDatabase(connectionId, databaseName)
        return
      }
      const defRes = await backend.tables.getDefinition(connectionId, databaseName, tableName, schemaName)
      if (!defRes.success || !defRes.columns) return
      const cols = defRes.columns
      invalidateCachePrefix(`db-meta:${connectionId}:`)
      set((state) => ({
        connections: state.connections.map((c) => {
          if (c.id !== connectionId) return c
          return {
            ...c,
            databases: c.databases.map((db) => {
              if (db.name !== databaseName) return db
              return {
                ...db,
                tables: db.tables.map((t) => {
                  if (t.name !== tableName) return t
                  return {
                    ...t,
                    columns: cols.map((col) => ({
                      name: col.name,
                      type: col.typeDefinition || col.type,
                      nullable: !col.notNull,
                      isPrimaryKey: col.primaryKey,
                      comment: col.comment
                    }))
                  }
                })
              }
            })
          }
        })
      }))
    },
    toggleConnection: async (connection) => {
      const isOpening = !connection.open
      const discard = !isOpening && (await approveTableLeave({ connectionId: connection.id, disconnect: true }))
      if (!isOpening && !discard) return { success: false, message: '已取消断开连接' }
      const startTime = performance.now()
      // 乐观更新：先翻转 UI 状态，失败时回滚
      set((state) => ({
        connections: state.connections.map((c) => (c.id === connection.id ? { ...c, open: isOpening } : c))
      }))
      try {
        const result = isOpening
          ? await backend.connections.open(connection.id)
          : await backend.connections.close(connection.id)
        if (!result.success) {
          // 回滚乐观状态
          set((state) => ({
            connections: state.connections.map((c) =>
              c.id === connection.id ? { ...c, open: connection.open } : c
            )
          }))
          return result
        }
        if (discard) discard()
        await get().actions.refreshConnection(connection.id)
        const elapsed = Math.round(performance.now() - startTime)
        if (isOpening) {
          get().actions.setConnectionLatency(connection.id, elapsed)
          const current = get().connections.find((c) => c.id === connection.id)
          if (current?.open && !isRemote(current) && getPreference('preloadTables')) {
            void get().actions.preloadDatabaseMetadata(current)
          }
        } else {
          get().actions.setConnectionLatency(connection.id, null)
        }
        return result
      } catch (err) {
        // 回滚乐观状态
        set((state) => ({
          connections: state.connections.map((c) => (c.id === connection.id ? { ...c, open: connection.open } : c))
        }))
        return { success: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
    duplicateConnection: async (connection) => {
      const result = await backend.connections.duplicate(connection.id)
      if (result.success && result.connectionId) {
        const newConn = await backend.connections.getOne(result.connectionId)
        if (newConn) {
          set((state) => ({ connections: [...state.connections, newConn] }))
        }
      }
      return result
    },
    deleteConnection: async (connection) => {
      const discard = await approveTableLeave({ connectionId: connection.id, disconnect: true })
      if (!discard) return { success: false, message: '已取消删除连接' }
      const result = await backend.connections.delete(connection.id, connection.name)
      if (result.success) {
        discard()
        invalidateCachePrefix('db-meta:' + connection.id + ':')
        invalidateCachePrefix('table-data:' + connection.id + '|')
        get().actions.setConnectionLatency(connection.id, null)
        set((state) => ({ connections: state.connections.filter((c) => c.id !== connection.id) }))
      }
      return result
    },
    runSqlFile: async (connection) => {
      const res = await backend.connections.previewSqlFile(connection.id)
      if (res.canceled) return { success: false, message: '已取消选择文件' }
      if (!res.success) {
        window.alert(res.message || '读取 SQL 文件失败')
        return { success: false, message: res.message || '读取 SQL 文件失败' }
      }
      useDialogStore.getState().actions.setRunSqlFilePreviewData(res)
      return { success: true, message: '已准备预览 SQL 文件' }
    },
    runDatabaseSqlFile: async (connection, database) => {
      const res = await backend.connections.previewSqlFile(connection.id, database.name)
      if (res.canceled) return { success: false, message: '已取消选择文件' }
      if (!res.success) {
        window.alert(res.message || '读取 SQL 文件失败')
        return { success: false, message: res.message || '读取 SQL 文件失败' }
      }
      useDialogStore.getState().actions.setRunSqlFilePreviewData(res)
      return { success: true, message: '已准备预览 SQL 文件' }
    },
    deleteDatabase: async (connection, database) => {
      const result = await backend.databases.delete(connection.id, database.name)
      if (result.success) {
        await get().actions.refreshConnection(connection.id)
      }
      return result
    },
    exportDatabaseSql: async (connection, database, tableName, includeData) => {
      useDialogStore.getState().actions.setExportSqlDialog({
        open: true,
        connection,
        database,
        table: database.tables.find((t) => t.name === tableName),
        includeData,
        status: 'selecting',
        progress: 0,
        message: '正在选择保存文件...'
      })
      const result = await backend.databases.exportSql(connection.id, database.name, tableName, includeData)
      if (result.canceled) {
        useDialogStore.getState().actions.setExportSqlDialog(null)
        return
      }
      useDialogStore.getState().actions.setExportSqlDialog({
        open: true,
        connection,
        database,
        table: database.tables.find((t) => t.name === tableName),
        includeData,
        status: result.success ? 'success' : 'error',
        progress: 100,
        message: result.message || (result.success ? '导出成功' : '导出失败'),
        filePath: result.filePath,
        sqlContent: result.sqlContent,
        totalLength: result.totalLength,
        isTruncated: result.isTruncated,
        error: result.success ? undefined : result.message
      })
    },
    setConnectionColor: async (connection, color) => {
      const result = await backend.connections.updateColor(connection.id, color)
      if (result.success) await get().actions.refreshConnection(connection.id)
      return result
    },
    setConnectionEnvironment: async (connection, environment, color) => {
      const result = await backend.connections.updateEnvironment(connection.id, environment)
      if (!result.success) return result
      if (color) await backend.connections.updateColor(connection.id, color)
      await get().actions.refreshConnection(connection.id)
    },
    exportConfig: async (options) => {
      return await backend.connections.exportConfig(options)
    },
    importConfig: async (options) => {
      const res = await backend.connections.importConfig(options)
      if (res.success) {
        set({ groupsRefreshRequest: get().groupsRefreshRequest + 1 })
        await get().actions.loadConnections()
      }
      return res
    },
    mergeDatabaseDetail: (connectionId, databaseDetail) => {
      set((state) => ({
        connections: state.connections.map((c) => {
          if (c.id !== connectionId) return c
          const exists = c.databases.some((db) => db.name === databaseDetail.name)
          return {
            ...c,
            databases: exists
              ? c.databases.map((db) => (db.name === databaseDetail.name ? databaseDetail : db))
              : [...c.databases, databaseDetail]
          }
        })
      }))
    },
    preloadDatabaseMetadata: async (connection) => {
      for (const db of connection.databases ?? []) {
        if (!get().connections.some((item) => item.id === connection.id && item.open)) break
        try {
          await get().actions.loadDatabaseMetadata(connection.id, db.name)
        } catch {
          /* 预加载失败的数据库在用户展开时重新读取。 */
        }
      }
    },
    loadDatabaseMetadata: async (connectionId, databaseName) => {
      // 同一数据库的并发请求去重，按连接偏好缓存。
      const cacheKey = `db-meta:${connectionId}:${databaseName}`
      const ttlMs = getPreference('metadataTTL', connectionId) * 1000
      const detail = await cachedRequest(
        cacheKey,
        () => backend.connections.readDatabaseDetail(connectionId, databaseName),
        { ttlMs }
      )
      if (!detail) {
        // 读取失败（如连接已被关闭）不缓存，否则接下来一分钟内的点击都会命中空结果
        invalidateCache(cacheKey)
        return null
      }
      get().actions.mergeDatabaseDetail(connectionId, detail)
      return detail
    },
    updateSortOrders: async (orders) => {
      const res = await backend.connections.updateSortOrders(orders)
      if (res.success) {
        await get().actions.loadConnections()
      }
      return res
    }
  }
}))
