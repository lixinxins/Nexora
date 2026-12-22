import { create } from 'zustand'
import { useTabStore } from '../useTabStore'
export const useTableDesignerTabsStore = create((set, get) => ({
  tableDialogs: [],
  activeTableDialogId: null,
  dirtyTabs: new Set(),
  saveHandlers: new Map(),
  pendingCloseTab: null,
  setTabDirty: (id, isDirty, saveHandler) => {
    set((state) => {
      const nextDirty = new Set(state.dirtyTabs)
      if (isDirty) nextDirty.add(id)
      else nextDirty.delete(id)
      const nextSave = new Map(state.saveHandlers)
      if (saveHandler) nextSave.set(id, saveHandler)
      else if (!isDirty) nextSave.delete(id)
      return { dirtyTabs: nextDirty, saveHandlers: nextSave }
    })
  },
  setPendingCloseTab: (target) => set({ pendingCloseTab: target }),
  designTable: (connection, database, table, column) => {
    const focusField = column ? { name: column } : null
    const existing = get().tableDialogs.find(
      (tab) =>
        tab.connection.id === connection.id &&
        tab.database.name === database.name &&
        tab.table &&
        tab.table.name === table.name &&
        tab.table.schemaName === table.schemaName
    )
    if (existing) {
      if (focusField)
        set((state) => ({
          tableDialogs: state.tableDialogs.map((tab) => (tab.id === existing.id ? { ...tab, focusField } : tab))
        }))
      useTabStore.getState().activateWorkspaceTab({ kind: 'tables', id: existing.id })
      return
    }
    const id = crypto.randomUUID()
    set((state) => ({
      tableDialogs: [...state.tableDialogs, { id, connection, database, table, focusField }],
      activeTableDialogId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'tables' })
  },
  openTableDesigner: (connection, database, schemaName) => {
    const id = crypto.randomUUID()
    set((state) => ({
      tableDialogs: [...state.tableDialogs, { id, connection, database, schemaName }],
      activeTableDialogId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'tables' })
  },
  closeTableDesigner: (id) => {
    const state = get()
    if (state.dirtyTabs.has(id)) {
      const tab = state.tableDialogs.find((t) => t.id === id)
      const name = tab?.table?.name || '新建数据表'
      set({ pendingCloseTab: { id, tableName: name } })
      return
    }
    get().forceCloseTableDesigner(id)
  },
  forceCloseTableDesigner: (id) => {
    set((state) => {
      const nextDirty = new Set(state.dirtyTabs)
      nextDirty.delete(id)
      const nextSave = new Map(state.saveHandlers)
      nextSave.delete(id)
      return { dirtyTabs: nextDirty, saveHandlers: nextSave, pendingCloseTab: null }
    })
    useTabStore.getState().closeWithFallback('tables', id)
  },
  updateTableDialog: (id, table) => {
    set((state) => ({
      tableDialogs: state.tableDialogs.map((t) => (t.id === id ? { ...t, table } : t))
    }))
  }
}))
