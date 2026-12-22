import { create } from 'zustand'
import { getPreference } from './usePreferences'
import { useSidebarStore } from './useSidebarStore'

import { LS_KEYS } from '../utils/localStorage-keys'
import { useDatabaseTabsStore } from './tabs/useDatabaseTabs'
import { useTableDesignerTabsStore } from './tabs/useTableDesignerTabs'
import { useQueryTabsStore } from './tabs/useQueryTabs'
import { useTableDataTabsStore } from './tabs/useTableDataTabs'
import { useTerminalTabsStore } from './tabs/useTerminalTabs'
import { useDocTabsStore } from './tabs/useDocTabs'

import { sectionForKind } from '../utils/workspace-sections'

function changeSection(section) {
  useSidebarStore.setState({
    search: '',
    contextMenu: null,
    tableSelection: null,
    selectedTable: '',
    focusedConnectionId: null
  })
  return section
}
// ── helpers ──────────────────────────────────────────────────────────
/** Fallback priority when the active tab is closed with no adjacent sibling. */
const FALLBACK_PRIORITY = ['database', 'tables', 'queries', 'data', 'terminal', 'doc']
function getSliceState(kind) {
  switch (kind) {
    case 'database': {
      const s = useDatabaseTabsStore.getState()
      return { items: s.databaseTabs, activeId: s.activeDatabaseTabId }
    }
    case 'tables': {
      const s = useTableDesignerTabsStore.getState()
      return { items: s.tableDialogs, activeId: s.activeTableDialogId }
    }
    case 'queries': {
      const s = useQueryTabsStore.getState()
      return { items: s.queryTabs, activeId: s.activeQueryId }
    }
    case 'data': {
      const s = useTableDataTabsStore.getState()
      return { items: s.tableDataTabs, activeId: s.activeTableDataId }
    }
    case 'terminal': {
      const s = useTerminalTabsStore.getState()
      return { items: s.sshTerminalTabs, activeId: s.activeSshTerminalId }
    }
    case 'doc': {
      const s = useDocTabsStore.getState()
      return { items: s.docTabs, activeId: s.activeDocId }
    }
  }
}
function findFallbackTarget(excludeKind) {
  for (const kind of FALLBACK_PRIORITY) {
    if (kind === excludeKind || sectionForKind(kind) !== sectionForKind(excludeKind)) continue
    const slice = getSliceState(kind)
    if (slice.items.length > 0) {
      return { kind, id: slice.items[0].id }
    }
  }
  return null
}
function activateSliceId(kind, id) {
  switch (kind) {
    case 'database':
      useDatabaseTabsStore.setState({ activeDatabaseTabId: id })
      break
    case 'tables':
      useTableDesignerTabsStore.setState({ activeTableDialogId: id })
      break
    case 'queries':
      useQueryTabsStore.setState({ activeQueryId: id })
      break
    case 'data':
      useTableDataTabsStore.setState({ activeTableDataId: id })
      break
    case 'terminal':
      useTerminalTabsStore.setState({ activeSshTerminalId: id })
      break
    case 'doc':
      useDocTabsStore.setState({ activeDocId: id })
      break
  }
}
export const useTabStore = create((set) => ({
  activeSection: getPreference('startup'),
  lastWorkspace: { welcome: null, toolbox: null, settings: null, database: null, ssh: null, doc: null },
  activeTool: null,
  toolSessions: {},
  transferBusy: false,
  updateTool: (id, patch) => set(state => {
    const session = state.toolSessions[id]
    if (!session || Object.entries(patch).every(([k,v]) => session[k] === v)) return state
    const toolSessions = { ...state.toolSessions, [id]: { ...session, ...patch } }
    return { toolSessions, transferBusy: Object.values(toolSessions).some(s => s.busy) }
  }),
  openTool: (mode, input) => {
    useTabStore.getState().switchSection('toolbox')
    set(state => {
      if (!mode) return { activeTool: null }
      const sessions = Object.values(state.toolSessions)
      const previous = sessions.filter(t => t.mode === mode).at(-1)
      if (previous && (!input || mode === 'tasks')) return {activeTool: previous.id}
      const id = crypto.randomUUID()
      const order = Math.max(0, ...sessions.filter(t => t.mode === mode).map(t => t.order)) + 1
      const tab = { ...input, mode, id, order }
      return {activeTool:id,toolSessions:{...state.toolSessions,[id]:tab}}
    })
  },
  closeTool: id => set(state => {
    if (state.toolSessions[id]?.busy) return state
    const toolSessions = {...state.toolSessions}
    const list = Object.keys(toolSessions)
    const index = list.indexOf(id)
    delete toolSessions[id]
    return {toolSessions, activeTool:state.activeTool === id ? list[index+1] ?? list[index-1] ?? null : state.activeTool}
  }),
  activeWorkspace: null,
  switchSection: (section) => {
    const state = useTabStore.getState()
    if (section === state.activeSection || !Object.hasOwn(state.lastWorkspace, section)) return
    const kind = state.lastWorkspace[section]
    const id = kind && getSliceState(kind).activeId
    if (id) state.activateWorkspaceTab({ kind, id })
    else set({ activeSection: changeSection(section), activeWorkspace: null })
  },
  pinnedTabIds: (() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(LS_KEYS.PINNED_TABS) ?? '[]'))
    } catch {
      return new Set()
    }
  })(),
  tabOrder: [],
  lruTabIds: [],
  // Keep the most recent five heavy views mounted without a second render after activation.
  recentHeavyIds: [],
  activateWorkspaceTab: (tab) => {
    if (!tab) {
      useSidebarStore.setState({ selectedTable: '', tableSelection: null })
      set((state) => ({
        activeWorkspace: null,
        lastWorkspace: { ...state.lastWorkspace, [state.activeSection]: null }
      }))
      return
    }
    const current = useTabStore.getState()
    const section = sectionForKind(tab.kind)
    if (section !== current.activeSection) changeSection(section)
    if (tab.kind === 'data') {
      const data = useTableDataTabsStore.getState().tableDataTabs.find((t) => t.id === tab.id)
      const selected = useSidebarStore.getState().tableSelection
      if (data && !(selected?.names.size > 1)) {
        const { connection, database, table } = data
        const scope = JSON.stringify([connection.id, database.name, table.schemaName])
        useSidebarStore.setState({
          tableSelection: { scope, names: new Set([table.name]), anchor: table.name },
          selectedTable: '',
          focusedConnectionId: connection.id
        })
      }
    }
    if (tab.kind === 'terminal') {
      const session = useTerminalTabsStore.getState().sshTerminalTabs.find((t) => t.id === tab.id)
      if (session) useSidebarStore.setState({ focusedConnectionId: session.connection.id })
    }
    const alreadySelected = getSliceState(tab.kind).activeId === tab.id
    if (alreadySelected && current.activeWorkspace === tab.kind && current.lruTabIds[0] === tab.id) return
    set((state) => {
      const nextLru = [tab.id, ...state.lruTabIds.filter((id) => id !== tab.id)].slice(0, 20)
      const heavy = ['data', 'database', 'doc'].includes(tab.kind)
      const tabOrder = state.tabOrder.slice()
      if (!tabOrder.includes(tab.id)) {
        const previous = state.tabOrder.indexOf(state.lruTabIds[0])
        if (getPreference('newTabPosition') === 'after' && previous >= 0) tabOrder.splice(previous + 1, 0, tab.id)
        else tabOrder.push(tab.id)
      }
      return {
        activeSection: section,
        activeWorkspace: tab.kind,
        lastWorkspace: { ...state.lastWorkspace, [section]: tab.kind },
        lruTabIds: nextLru,
        tabOrder,
        recentHeavyIds: heavy
          ? [tab.id, ...state.recentHeavyIds.filter((id) => id !== tab.id)].slice(0, 5)
          : state.recentHeavyIds
      }
    })
    if (!alreadySelected) activateSliceId(tab.kind, tab.id)
  },
  closeWithFallback: (sliceKey, closingId) => {
    if (useTabStore.getState().pinnedTabIds.has(closingId)) {
      return
    }
    const slice = getSliceState(sliceKey)
    const focused = useTabStore.getState().activeWorkspace === sliceKey
    const closingIndex = slice.items.findIndex((t) => t.id === closingId)
    const remaining = slice.items.filter((t) => t.id !== closingId)
    const updateSliceItems = () => {
      switch (sliceKey) {
        case 'database':
          useDatabaseTabsStore.setState({ databaseTabs: remaining })
          break
        case 'tables':
          useTableDesignerTabsStore.setState({ tableDialogs: remaining })
          break
        case 'queries':
          useQueryTabsStore.setState({ queryTabs: remaining })
          break
        case 'data':
          useTableDataTabsStore.setState({ tableDataTabs: remaining })
          break
        case 'terminal':
          useTerminalTabsStore.setState({ sshTerminalTabs: remaining })
          break
        case 'doc':
          useDocTabsStore.setState({ docTabs: remaining })
          useDocTabsStore.getState().releaseClosed(remaining)
          break
      }
    }
    if (closingIndex < 0) return
    updateSliceItems()
    set((s) => ({
      recentHeavyIds: s.recentHeavyIds.filter((id) => id !== closingId),
      tabOrder: s.tabOrder.filter((id) => id !== closingId),
      lruTabIds: s.lruTabIds.filter((id) => id !== closingId)
    }))
    if (slice.activeId !== closingId) return
    const sibling = remaining[Math.max(0, closingIndex - 1)]
    activateSliceId(sliceKey, sibling?.id ?? null)
    if (!focused) return
    const recent = useTabStore.getState().lruTabIds
    for (const id of recent) {
      const kind = FALLBACK_PRIORITY.find(
        (k) => sectionForKind(k) === sectionForKind(sliceKey) && getSliceState(k).items.some((t) => t.id === id)
      )
      if (kind) {
        useTabStore.getState().activateWorkspaceTab({ kind, id })
        return
      }
    }
    useTabStore
      .getState()
      .activateWorkspaceTab(sibling ? { kind: sliceKey, id: sibling.id } : findFallbackTarget(sliceKey))
  },
  togglePinTab: (id) => {
    set((state) => {
      const next = new Set(state.pinnedTabIds)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(LS_KEYS.PINNED_TABS, JSON.stringify([...next]))
      } catch {
        /* ignore */
      }
      return { pinnedTabIds: next }
    })
  },
  reorderTabs: (sourceId, targetId, currentIds) => {
    if (sourceId === targetId) return
    set((state) => {
      if (state.pinnedTabIds.has(sourceId) !== state.pinnedTabIds.has(targetId)) return state
      const base = currentIds
      const fromIndex = base.indexOf(sourceId)
      const toIndex = base.indexOf(targetId)
      if (fromIndex === -1 || toIndex === -1) return state
      const next = [...base]
      const [moved] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, moved)
      return { tabOrder: [...state.tabOrder.filter((id) => !currentIds.includes(id)), ...next] }
    })
  },
  renameTableInTabs: (oldName, newName, connectionId, databaseName, schemaName) => {
    useTableDesignerTabsStore.setState((state) => ({
      tableDialogs: state.tableDialogs.map((tab) =>
        tab.connection.id === connectionId &&
        tab.database.name === databaseName &&
        tab.table?.name === oldName &&
        tab.table?.schemaName === schemaName
          ? { ...tab, table: { ...tab.table, name: newName } }
          : tab
      )
    }))
    useTableDataTabsStore.setState((state) => ({
      tableDataTabs: state.tableDataTabs.map((tab) =>
        tab.connection.id === connectionId &&
        tab.database.name === databaseName &&
        tab.table.name === oldName &&
        tab.table.schemaName === schemaName
          ? { ...tab, table: { ...tab.table, name: newName } }
          : tab
      )
    }))
  }
}))
