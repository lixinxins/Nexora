import { getPreference } from './usePreferences'
import { create } from 'zustand'
import { LS_KEYS } from '../utils/localStorage-keys'
export const useUIStore = create((set) => ({
  sidebarCollapsed: (() => {
    try {
      return localStorage.getItem(LS_KEYS.SIDEBAR_COLLAPSED) === 'true'
    } catch {
      return false
    }
  })(),
  statusInfo: {
    ping: null,
    version: '',
    charset: 'UTF-8',
    dbConnectedCount: 0,
    sshConnectedCount: 0,
    focusedItem: null
  },
  recentConnections: (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEYS.RECENT_CONNECTIONS) ?? '[]')
      return Array.isArray(saved) ? saved.slice(0, getPreference('recentLimit')) : []
    } catch {
      return []
    }
  })(),
  actions: {
    toggleSidebarCollapsed: () => {
      set((state) => {
        const next = !state.sidebarCollapsed
        localStorage.setItem(LS_KEYS.SIDEBAR_COLLAPSED, String(next))
        return { sidebarCollapsed: next }
      })
    },
    setSidebarCollapsed: (collapsed) => {
      localStorage.setItem(LS_KEYS.SIDEBAR_COLLAPSED, String(collapsed))
      set({ sidebarCollapsed: collapsed })
    },
    setStatusInfo: (statusInfo) => set({ statusInfo }),
    setFocusedItem: (item) =>
      set((state) => ({
        statusInfo: { ...state.statusInfo, focusedItem: item }
      })),
    rememberDatabase: (connection, databaseName) => {
      const entry = {
        connectionId: connection.id,
        connectionName: connection.name,
        databaseName,
        engine: connection.engine,
        ts: Date.now()
      }
      set((state) => {
        const next = [
          entry,
          ...state.recentConnections.filter(
            (r) => !(r.connectionId === entry.connectionId && r.databaseName === entry.databaseName)
          )
        ].slice(0, getPreference('recentLimit'))
        try {
          localStorage.setItem(LS_KEYS.RECENT_CONNECTIONS, JSON.stringify(next))
        } catch {
          /* 存储空间不足时仍允许打开数据库。 */
        }
        return { recentConnections: next }
      })
    }
  }
}))
