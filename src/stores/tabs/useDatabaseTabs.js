import { create } from 'zustand'
import { useUIStore } from '../useUIStore'
import { useTabStore } from '../useTabStore'
export const useDatabaseTabsStore = create((set, get) => ({
  databaseTabs: [],
  activeDatabaseTabId: null,
  openDatabaseOverview: (connection, database, options = {}) => {
    if (!options.restoring) useUIStore.getState().actions.rememberDatabase(connection, database.name)
    const existingTab = get().databaseTabs.find(
      (tab) =>
        tab.connectionId === connection.id &&
        tab.databaseName === database.name &&
        tab.schemaName === options.schemaName
    )
    if (existingTab) {
      if (options.search)
        set((state) => ({
          databaseTabs: state.databaseTabs.map((tab) =>
            tab.id === existingTab.id ? { ...tab, searchRequest: crypto.randomUUID() } : tab
          )
        }))
      useTabStore.getState().activateWorkspaceTab({ id: existingTab.id, kind: 'database' })
      return
    }
    const id = crypto.randomUUID()
    set((state) => ({
      databaseTabs: [
        ...state.databaseTabs,
        {
          id,
          connectionId: connection.id,
          connectionName: connection.name,
          databaseName: database.name,
          schemaName: options.schemaName,
          searchRequest: options.search ? crypto.randomUUID() : null
        }
      ],
      activeDatabaseTabId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'database' })
  },
  closeDatabaseOverview: (id) => {
    useTabStore.getState().closeWithFallback('database', id)
  }
}))
