import { create } from 'zustand'
import { useUIStore } from '../useUIStore'
import { useTabStore } from '../useTabStore'
export const useTableDataTabsStore = create((set, get) => ({
  tableDataTabs: [],
  activeTableDataId: null,
  dirtyDataTabIds: new Set(),
  setDataTabDirty: (id, dirty) => {
    set((state) => {
      const has = state.dirtyDataTabIds.has(id)
      if (has === dirty) return state
      const next = new Set(state.dirtyDataTabIds)
      if (dirty) next.add(id)
      else next.delete(id)
      return { dirtyDataTabIds: next }
    })
  },
  openTableData: (connection, database, table, options = {}) => {
    if (!options.restoring) useUIStore.getState().actions.rememberDatabase(connection, database.name)
    const existingTab = get().tableDataTabs.find(
      (tab) =>
        tab.connection.id === connection.id &&
        tab.database.name === database.name &&
        tab.table.name === table.name &&
        tab.table.schemaName === table.schemaName &&
        JSON.stringify(tab.initialFilter) === JSON.stringify(options.initialFilter)
    )
    if (existingTab) {
      useTabStore.getState().activateWorkspaceTab({ id: existingTab.id, kind: 'data' })
      return
    }
    const id = crypto.randomUUID()
    set((state) => ({
      tableDataTabs: [
        ...state.tableDataTabs,
        { id, connection, database, table, initialFilter: options.initialFilter }
      ],
      activeTableDataId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'data' })
  },
  closeTableData: (id) => {
    set((state) => {
      if (!state.dirtyDataTabIds.has(id)) return state
      const next = new Set(state.dirtyDataTabIds)
      next.delete(id)
      return { dirtyDataTabIds: next }
    })
    useTabStore.getState().closeWithFallback('data', id)
  }
}))
