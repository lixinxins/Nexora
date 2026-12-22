import { create } from 'zustand'
import { useTabStore } from '../useTabStore'
function nextNumber(state, connection) {
  const used = new Set(
    state.sshTerminalTabs.filter((t) => t.connection.id === connection.id).map((t) => t.number)
  )
  let n = 1
  while (used.has(n)) n++
  return n
}
export const useTerminalTabsStore = create((set, get) => ({
  sshTerminalTabs: [],
  activeSshTerminalId: null,
  setSessionStatus: (id, sessionStatus) =>
    set((state) => {
      const tab = state.sshTerminalTabs.find((item) => item.id === id)
      if (!tab || tab.sessionStatus === sessionStatus) return state
      return {
        sshTerminalTabs: state.sshTerminalTabs.map((item) =>
          item.id === id ? { ...item, sessionStatus } : item
        )
      }
    }),
  openSshTerminal: (connection, command) => {
    const request = command ? { command } : null
    const existing = get().sshTerminalTabs.find((tab) => tab.connection.id === connection.id)
    if (existing) {
      if (request)
        set((state) => ({
          sshTerminalTabs: state.sshTerminalTabs.map((tab) =>
            tab.id === existing.id ? { ...tab, request } : tab
          )
        }))
      useTabStore.getState().activateWorkspaceTab({ id: existing.id, kind: 'terminal' })
      return
    }
    const id = crypto.randomUUID()
    set((state) => ({
      sshTerminalTabs: [
        ...state.sshTerminalTabs,
        { id, connection, request, number: nextNumber(state, connection) }
      ],
      activeSshTerminalId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'terminal' })
  },
  createSshTerminal: (connection) => {
    const id = crypto.randomUUID()
    set((state) => ({
      sshTerminalTabs: [...state.sshTerminalTabs, { id, connection, number: nextNumber(state, connection) }],
      activeSshTerminalId: id
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'terminal' })
  },
  closeSshTerminal: (id) => {
    useTabStore.getState().closeWithFallback('terminal', id)
  }
}))
