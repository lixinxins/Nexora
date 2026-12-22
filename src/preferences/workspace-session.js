import {
  useTabStore,
  useConnectionStore,
  useDatabaseTabsStore,
  useDocTabsStore,
  useTableDataTabsStore,
  useUIStore
} from '../stores'
import { getPreference } from '../stores/usePreferences'
import { isRemote } from '../utils/workspace-sections'

const key = 'nexora.session.v1'

export function rememberWorkspace() {
  try {
    if (!getPreference('restoreTabs')) return localStorage.removeItem(key)
    const tabs = [
      ...useDatabaseTabsStore
        .getState()
        .databaseTabs.map((t) => ({
          id: t.id,
          kind: 'database',
          connection: t.connectionId,
          name: t.connectionName,
          db: t.databaseName,
          schemaName: t.schemaName
        })),
      ...useTableDataTabsStore
        .getState()
        .tableDataTabs.map((t) => ({
          id: t.id,
          kind: 'data',
          connection: t.connection.id,
          name: t.connection.name,
          db: t.database.name,
          table: t.table.name,
          schemaName: t.table.schemaName
        })),
      ...useDocTabsStore.getState().docTabs.map((t) => ({ id: t.id, kind: 'doc' }))
    ]
    const order = useTabStore.getState().tabOrder
    tabs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    localStorage.setItem(key, JSON.stringify(tabs))
  } catch {
    /* 页面退出期间存储不可用。 */
  }
}

export async function restoreWorkspace(cancelled) {
  const recent = useUIStore.getState().recentConnections[0]
  if (getPreference('autoConnect') && recent) {
    const store = useConnectionStore.getState()
    const conn = store.connections.find(
      (c) => c.id === recent.connectionId && c.name === recent.connectionName && !isRemote(c)
    )
    if (conn && !conn.open) await store.actions.toggleConnection(conn)
  }
  if (cancelled() || !getPreference('restoreTabs')) return
  let tabs
  try {
    tabs = JSON.parse(localStorage.getItem(key) || '[]')
  } catch {
    return
  }
  if (!Array.isArray(tabs) || !tabs.length) return
  if (tabs.some((tab) => tab?.kind === 'doc')) await useDocTabsStore.getState().hydrate()
  const startup = getPreference('startup')
  const current = useTabStore.getState()
  if (cancelled() || current.activeSection !== startup || current.tabOrder.length || current.activeTool) return
  // 只恢复已有资源，不自动打开其他连接、执行查询或恢复远程会话。
  for (const tab of tabs) {
    if (!tab) continue
    if (tab.kind === 'doc') {
      await useDocTabsStore.getState().reopenDoc(tab.id)
      continue
    }
    const conn = useConnectionStore
      .getState()
      .connections.find((c) => c.open && c.id === tab.connection && c.name === tab.name && !isRemote(c))
    const db = conn?.databases?.find((db) => db.name === tab.db)
    if (!db) continue
    if (tab.kind === 'database')
      useDatabaseTabsStore
        .getState()
        .openDatabaseOverview(conn, db, { schemaName: tab.schemaName, restoring: true })
    if (tab.kind === 'data') {
      const source = tab.schemaName ? db.schemas?.find((s) => s.name === tab.schemaName) : db
      const table = source?.tables?.find((t) => t.name === tab.table)
      if (table)
        useTableDataTabsStore
          .getState()
          .openTableData(conn, db, { ...table, schemaName: tab.schemaName }, { restoring: true })
    }
  }
  useTabStore.getState().switchSection(startup)
}
