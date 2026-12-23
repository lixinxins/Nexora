import { create } from 'zustand'
import { useConnectionStore } from './useConnectionStore'
export const useSidebarStore = create((set) => ({
  expandedConnections: new Set(),
  expandedDatabases: new Set(),
  loadedEmptyDatabases: new Set(),
  loadingDatabases: new Set(),
  expandedGroups: new Set(),
  expandedTables: new Set(),
  expandedTableGroups: new Set(),
  selectedTable: '',
  tableSelection: null,
  togglingConnections: new Set(),
  search: '',
  contextMenu: null,
  focusedConnectionId: null,
  actions: {
    forgetDatabase: (key) => set((state) => {
      const remove = (items) => {
        const next = new Set(items)
        next.delete(key)
        return next
      }
      return {
        expandedDatabases: remove(state.expandedDatabases),
        loadedEmptyDatabases: remove(state.loadedEmptyDatabases),
        loadingDatabases: remove(state.loadingDatabases),
        selectedTable: state.selectedTable === key ? '' : state.selectedTable
      }
    }),
    setExpandedConnections: (updater) => {
      set((state) => ({
        expandedConnections: typeof updater === 'function' ? updater(state.expandedConnections) : updater
      }))
    },
    setExpandedDatabases: (updater) => {
      set((state) => ({
        expandedDatabases: typeof updater === 'function' ? updater(state.expandedDatabases) : updater
      }))
    },
    setLoadedEmptyDatabases: (updater) => {
      set((state) => ({
        loadedEmptyDatabases: typeof updater === 'function' ? updater(state.loadedEmptyDatabases) : updater
      }))
    },
    setLoadingDatabases: (updater) => {
      set((state) => ({
        loadingDatabases: typeof updater === 'function' ? updater(state.loadingDatabases) : updater
      }))
    },
    setExpandedGroups: (updater) => {
      set((state) => ({
        expandedGroups: typeof updater === 'function' ? updater(state.expandedGroups) : updater
      }))
    },
    setExpandedTables: (updater) => {
      set((state) => ({
        expandedTables: typeof updater === 'function' ? updater(state.expandedTables) : updater
      }))
    },
    setExpandedTableGroups: (updater) => {
      set((state) => ({
        expandedTableGroups: typeof updater === 'function' ? updater(state.expandedTableGroups) : updater
      }))
    },
    clearTableSelection: () => set((state) => (state.tableSelection ? { tableSelection: null } : state)),
    selectTables: (scope, name, tables, mode) =>
      set((state) => {
        const previous = state.tableSelection?.scope === scope ? state.tableSelection : null
        const names = new Set(previous?.names)
        let anchor = name
        if (mode === 'range' && previous?.anchor) {
          const start = tables.findIndex((t) => t.name === previous.anchor)
          const end = tables.findIndex((t) => t.name === name)
          if (start >= 0 && end >= 0) {
            names.clear()
            for (const t of tables.slice(Math.min(start, end), Math.max(start, end) + 1)) names.add(t.name)
            anchor = previous.anchor
          } else names.add(name)
        } else if (mode === 'toggle') {
          if (names.has(name)) names.delete(name)
          else names.add(name)
        } else {
          names.clear()
          names.add(name)
        }
        return { tableSelection: names.size ? { scope, names, anchor } : null, selectedTable: '' }
      }),
    setSelectedTable: (value) => {
      set((state) => ({
        selectedTable: typeof value === 'function' ? value(state.selectedTable) : value
      }))
    },
    setTogglingConnections: (updater) => {
      set((state) => ({
        togglingConnections: typeof updater === 'function' ? updater(state.togglingConnections) : updater
      }))
    },
    setSearch: (value) => {
      set((state) => ({
        tableSelection: null,
        search: typeof value === 'function' ? value(state.search) : value
      }))
    },
    setContextMenu: (value) => {
      set((state) => ({
        contextMenu: typeof value === 'function' ? value(state.contextMenu) : value
      }))
    },
    setFocusedConnectionId: (id) => set({ focusedConnectionId: id }),
    loadDatabaseDetail: async (connection, database) => {
      try {
        const detail = await useConnectionStore
          .getState()
          .actions.loadDatabaseMetadata(connection.id, database.name)
        if (!detail) return null
        const updatedConn = useConnectionStore.getState().connections.find((c) => c.id === connection.id)
        const updatedDb = updatedConn?.databases.find((db) => db.name === database.name)
        return updatedConn && updatedDb ? { connection: updatedConn, database: updatedDb } : null
      } catch {
        return null
      }
    }
  }
}))
