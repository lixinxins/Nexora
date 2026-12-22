import { create } from 'zustand'
export const useEditorStore = create((set, get) => ({
  sqlCache: new Map(),
  actions: {
    setSqlCache: (id, sql) => {
      set((state) => {
        const next = new Map(state.sqlCache)
        next.set(id, sql)
        return { sqlCache: next }
      })
    },
    getSqlCache: (id) => get().sqlCache.get(id),
    removeSqlCache: (id) => {
      set((state) => {
        const next = new Map(state.sqlCache)
        next.delete(id)
        return { sqlCache: next }
      })
    }
  }
}))
