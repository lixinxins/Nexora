import { create } from 'zustand'
import { useTabStore } from '../useTabStore'
export const useQueryTabsStore = create((set, get) => ({
  queryTabs: [],
  activeQueryId: null,
  dirtyQueryIds: new Set(),
  protectedQueries: {},
  protectQuery(id, reason) {
    if ((get().protectedQueries[id] || '') === reason) return
    const protectedQueries = { ...get().protectedQueries }
    if (reason) protectedQueries[id] = reason
    else delete protectedQueries[id]
    set({ protectedQueries })
  },
  // 关闭非活动标签时也需要拿到完整的实时文本。输入时不替换 queryTabs，避免整页重绘。
  sqlById: {},
  updateQueryText: (id, sql) => {
    const { queryTabs, dirtyQueryIds, sqlById } = get()
    const tab = queryTabs.find((item) => item.id === id)
    if (!tab || sqlById[id] === sql) return
    const dirty = tab.context.savedQueryId ? sql !== tab.context.initialSql : Boolean(sql.trim())
    const next = { sqlById: { ...sqlById, [id]: sql } }
    if (dirty !== dirtyQueryIds.has(id)) {
      next.dirtyQueryIds = new Set(dirtyQueryIds)
      if (dirty) next.dirtyQueryIds.add(id)
      else next.dirtyQueryIds.delete(id)
    }
    set(next)
  },
  markQuerySaved: (id, saved, connection, databaseName) => {
    set((state) => {
      const dirtyQueryIds = new Set(state.dirtyQueryIds)
      dirtyQueryIds.delete(id)
      return {
        dirtyQueryIds,
        queryTabs: state.queryTabs.map((tab) =>
          tab.id !== id
            ? tab
            : {
                ...tab,
                context: {
                  ...tab.context,
                  connectionId: connection.id,
                  connectionName: connection.name,
                  databaseName,
                  initialSql: saved.sql,
                  title: saved.name,
                  savedQueryId: saved.id,
                  autoRun: false
                }
              }
        )
      }
    })
  },
  syncSavedQueries: (items) => {
    const byId = new Map(items.map((item) => [item.id, item]))
    set((state) => {
      const dirtyQueryIds = new Set(state.dirtyQueryIds)
      const queryTabs = state.queryTabs.map((tab) => {
        const { savedQueryId, title } = tab.context
        if (!savedQueryId) return tab
        const saved = byId.get(savedQueryId)
        if (saved) return title === saved.name ? tab : { ...tab, context: { ...tab.context, title: saved.name } }
        // 只解除保存记录的关联，保留标签、选区和最新 SQL，再次保存需要重新命名。
        if (state.sqlById[tab.id]?.trim()) dirtyQueryIds.add(tab.id)
        else dirtyQueryIds.delete(tab.id)
        return { ...tab, context: { ...tab.context, savedQueryId: undefined, title: undefined, autoRun: false } }
      })
      return { queryTabs, dirtyQueryIds }
    })
  },
  openSavedQuery: (connection, database, saved) => {
    const tab = get().queryTabs.find((item) => item.context.savedQueryId === saved.id)
    if (tab) return useTabStore.getState().activateWorkspaceTab({ id: tab.id, kind: 'queries' })
    get().addQueryTab({
      connectionId: connection.id,
      connectionName: connection.name,
      databaseName: database.name,
      savedQueryId: saved.id,
      title: saved.name,
      initialSql: saved.sql,
      autoRun: false
    })
  },
  addQueryTab: (context) => {
    const id = crypto.randomUUID()
    set((state) => ({
      queryTabs: [...state.queryTabs, { id, context }],
      activeQueryId: id
    }))
    if (!context.isProcessList) get().updateQueryText(id, context.initialSql ?? '')
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'queries' })
    return id
  },
  openQuery: (connection, database, recentConnections) => {
    recentConnections.push({
      connectionId: connection.id,
      connectionName: connection.name,
      databaseName: database.name,
      engine: connection.engine,
      ts: Date.now()
    })
    get().addQueryTab({
      connectionId: connection.id,
      connectionName: connection.name,
      databaseName: database.name
    })
  },
  openQueryWithSql: (connectionId, databaseName, sql, connections) => {
    const connection = connections.find((c) => c.id === connectionId)
    return get().addQueryTab({
      connectionId,
      connectionName: connection?.name ?? '',
      databaseName,
      initialSql: sql,
      autoRun: false
    })
  },
  openDefaultQuery: (activeDatabase) => {
    if (activeDatabase) {
      get().openQuery(activeDatabase.connection, activeDatabase.database, { push: () => {} })
    } else {
      get().addQueryTab({ connectionId: null, connectionName: '', databaseName: '' })
    }
  },
  closeQuery: (id) => {
    if (useTabStore.getState().pinnedTabIds.has(id)) return
    set((state) => {
      const dirtyQueryIds = new Set(state.dirtyQueryIds)
      dirtyQueryIds.delete(id)
      const sqlById = { ...state.sqlById }
      delete sqlById[id]
      return { dirtyQueryIds, sqlById }
    })
    useTabStore.getState().closeWithFallback('queries', id)
  },
  updateQueryDatabase: (id, connectionId, databaseName, connections) => {
    const connection = connections.find((item) => item.id === connectionId)
    set((state) => ({
      queryTabs: state.queryTabs.map((tab) =>
        tab.id === id
          ? {
              ...tab,
              context: {
                ...tab.context,
                connectionId,
                connectionName: connection?.name ?? '',
                databaseName
              }
            }
          : tab
      )
    }))
  }
}))
