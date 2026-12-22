import { hasOtherChanges } from './hooks/useQueryClose'
import QuerySaveProvider from './components/query/QuerySaveProvider'
import { rememberWorkspace, restoreWorkspace } from './preferences/workspace-session'
import { lazy, memo, Suspense, useEffect, useMemo } from 'react'
import { AppErrorBoundary } from './components/AppErrorBoundary'
// ── 布局组件 ──────────────────────────────────────────────
import { ActivityRail, AppHeader } from './components/layout/WorkspaceChrome'
import SectionHome from './components/layout/SectionHome'
import { useSidebarStore } from './stores/useSidebarStore'
import WorkspaceTabBar from './components/layout/WorkspaceTabBar'
import WelcomePage from './components/layout/WelcomePage'
import SettingsPage from './components/settings/SettingsPage'
import { usePreference } from './stores/usePreferences'
import ToolboxPage from './components/advanced-tools'
import { isStandalone } from './utils/workspace-sections'
import AppDialogs from './components/layout/AppDialogs'
import StatusBar from './components/layout/StatusBar'
// ── 侧栏 ─────────────────────────────────────────────────
import ConnectionSidebar from './components/ConnectionSidebar'
// ── 工作区组件 ────────────────────────────────────────────
import TableDataView from './components/TableDataWorkspace'
import DatabaseTablesView from './components/DatabaseTablesWorkspace'
import RdpDesktopWorkspace from './components/RdpDesktopWorkspace'

// Keep each tab's loading and error states inside its own content area.
function workspace(View) {
  return function WorkspaceTab(props) {
    const fallback = props.active ? (
      <div className="workspace-loading" role="status">
        正在加载…
      </div>
    ) : null
    return (
      <AppErrorBoundary active={props.active}>
        <Suspense fallback={fallback}>
          <View {...props} />
        </Suspense>
      </AppErrorBoundary>
    )
  }
}

const Sidebar = memo(ConnectionSidebar)
const TableDataWorkspace = memo(workspace(TableDataView))
const DatabaseTablesWorkspace = workspace(DatabaseTablesView)
const QueryWorkspace = workspace(lazy(() => import('./components/query/QueryWorkspace')))
const TableDialog = workspace(lazy(() => import('./components/TableDialog')))
const SshTerminalWorkspace = workspace(lazy(() => import('./components/SshTerminalWorkspace')))
const DocumentWorkspace = workspace(lazy(() => import('./components/doc/DocumentWorkspace')))
// ── Toast 通知系统 ─────────────────────────────────────────
import { useToastState, ToastProvider, ToastContainer } from './contexts/ToastContext'
// ── 状态管理 (Zustand Store) ──────────────────────────────
import { useConnectionStore } from './stores/useConnectionStore'
import {
  useTabStore,
  useDatabaseTabsStore,
  useTableDesignerTabsStore,
  useQueryTabsStore,
  useTableDataTabsStore,
  useTerminalTabsStore,
  useDocTabsStore
} from './stores'
import { useDialogStore } from './stores/useDialogStore'
// ── 自定义 Hook ──────────────────────────────────────────
import { useTableOperations } from './hooks/useTableOperations'

import { useInterfacePreferences } from './hooks/useInterfacePreferences'
import { useWorkspaceActions } from './hooks/useWorkspaceActions'
function App() {
  const isMacOS = navigator.userAgent.includes('Macintosh')
  useEffect(() => {
    const protectDrafts = (event) => {
      if (useQueryTabsStore.getState().dirtyQueryIds.size || Object.keys(useQueryTabsStore.getState().protectedQueries).length || hasOtherChanges()) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('pagehide', rememberWorkspace)
    window.addEventListener('beforeunload', protectDrafts)
    return () => {
      window.removeEventListener('pagehide', rememberWorkspace)
      window.removeEventListener('beforeunload', protectDrafts)
    }
  }, [])
  // ── Stores ────────────────────────────────────────────────
  const connections = useConnectionStore((s) => s.connections)
  const databaseTabs = useDatabaseTabsStore((s) => s.databaseTabs)
  const activeDatabaseTabId = useDatabaseTabsStore((s) => s.activeDatabaseTabId)
  const closeDatabaseOverview = useDatabaseTabsStore((s) => s.closeDatabaseOverview)
  const tableDialogs = useTableDesignerTabsStore((s) => s.tableDialogs)
  const activeTableDialogId = useTableDesignerTabsStore((s) => s.activeTableDialogId)
  const designTable = useTableDesignerTabsStore((s) => s.designTable)
  const openTableDesigner = useTableDesignerTabsStore((s) => s.openTableDesigner)
  const closeTableDesigner = useTableDesignerTabsStore((s) => s.closeTableDesigner)
  const queryTabs = useQueryTabsStore((s) => s.queryTabs)
  const activeQueryId = useQueryTabsStore((s) => s.activeQueryId)
  const protectedQueries = useQueryTabsStore((s) => s.protectedQueries)
  const dirtyQueryIds = useQueryTabsStore((s) => s.dirtyQueryIds)
  const closeQuery = useQueryTabsStore((s) => s.closeQuery)
  const tableDataTabs = useTableDataTabsStore((s) => s.tableDataTabs)
  const activeTableDataId = useTableDataTabsStore((s) => s.activeTableDataId)
  const dirtyDataTabIds = useTableDataTabsStore((s) => s.dirtyDataTabIds)
  const openTableData = useTableDataTabsStore((s) => s.openTableData)
  const closeTableData = useTableDataTabsStore((s) => s.closeTableData)
  const sshTerminalTabs = useTerminalTabsStore((s) => s.sshTerminalTabs)
  const activeSshTerminalId = useTerminalTabsStore((s) => s.activeSshTerminalId)
  const closeSshTerminal = useTerminalTabsStore((s) => s.closeSshTerminal)
  const docTabs = useDocTabsStore((s) => s.docTabs)
  const activeDocId = useDocTabsStore((s) => s.activeDocId)
  const docDraftStatus = useDocTabsStore((s) => s.draftStatus)
  const closeDocTab = useDocTabsStore((s) => s.closeDocTab)
  const section = useTabStore((s) => s.activeSection)
  const showStatus = usePreference('statusBar')
  const hasToolSessions = useTabStore((s) => Object.keys(s.toolSessions).length > 0)
  const activeWorkspace = useTabStore((s) => s.activeWorkspace)
  const pinnedTabIds = useTabStore((s) => s.pinnedTabIds)
  const activateWorkspaceTab = useTabStore((s) => s.activateWorkspaceTab)
  const closeWithFallback = useTabStore((s) => s.closeWithFallback)
  const togglePinTab = useTabStore((s) => s.togglePinTab)
  const dialogActions = useDialogStore((s) => s.actions)
  const recentHeavyIds = useTabStore((s) => s.recentHeavyIds)
  // 查询标签最多保活最近 12 个，避免大量标签常驻累积内存
  const recentQueryIds = useMemo(() => new Set(queryTabs.slice(-12).map((tab) => tab.id)), [queryTabs])
  // ── Custom Hooks ──────────────────────────────────────────
  const tableOps = useTableOperations()
  useInterfacePreferences()
  const { openDefaultQuery, updateQueryDatabase } = useWorkspaceActions()
  const newActions = {
    database: openDefaultQuery,
    ssh: () => dialogActions.setPalette('remote'),
    doc: () => dialogActions.setDocumentPicker(true)
  }
  useEffect(() => {
    let cancelled = false
    void useConnectionStore
      .getState()
      .actions.loadConnections()
      .then((items) => {
        if (cancelled) return
        void restoreWorkspace(() => cancelled)
        // 只展开示例库的资源树，不改变用户当前所在的模块或标签。
        const conn = items.find((item) => item.open && item.previewTable)
        const db = conn?.databases.find((item) => item.name === conn.defaultDatabase)
        const sidebar = useSidebarStore.getState()
        if (
          !db ||
          sidebar.focusedConnectionId != null ||
          sidebar.expandedConnections.size ||
          sidebar.search ||
          sidebar.contextMenu
        )
          return
        const key = conn.id + ':' + db.name
        useSidebarStore.setState({
          expandedConnections: new Set([conn.id]),
          expandedDatabases: new Set([key]),
          expandedGroups: new Set([key + ':tables'])
        })
      })
    return () => {
      cancelled = true
    }
  }, [])
  const { toasts, showToast, dismissToast } = useToastState()
  // ── Render ────────────────────────────────────────────────
  return (
    <ToastProvider showToast={showToast}>
      <QuerySaveProvider>
        <div className={`app${isMacOS ? ' platform-macos' : ''}`}>
          <AppHeader section={section} isMacOS={isMacOS} onQuery={openDefaultQuery} />
          <div className="content">
            <ActivityRail section={section} />
            <Sidebar />

            <main className="content-area table-designer-workspace query-workspace-shell">
              {section === 'settings' && <SettingsPage />}
              {section === 'welcome' && <WelcomePage newActions={newActions} />}
              {(section === 'toolbox' || hasToolSessions) && <ToolboxPage active={section === 'toolbox'} />}
              {!isStandalone(section) && (
                <WorkspaceTabBar
                  key={section}
                  section={section}
                  onNew={newActions[section]}
                  activeWorkspace={activeWorkspace}
                  activateWorkspaceTab={activateWorkspaceTab}
                  databaseTabs={databaseTabs}
                  activeDatabaseTabId={activeDatabaseTabId}
                  closeDatabaseOverview={closeDatabaseOverview}
                  tableDialogs={tableDialogs}
                  activeTableDialogId={activeTableDialogId}
                  closeTableDesigner={closeTableDesigner}
                  queryTabs={queryTabs}
                  activeQueryId={activeQueryId}
                  closeQuery={closeQuery}
                  tableDataTabs={tableDataTabs}
                  activeTableDataId={activeTableDataId}
                  closeTableData={closeTableData}
                  sshTerminalTabs={sshTerminalTabs}
                  activeSshTerminalId={activeSshTerminalId}
                  closeSshTerminal={closeSshTerminal}
                  docTabs={docTabs}
                  activeDocId={activeDocId}
                  closeDocTab={closeDocTab}
                  pinnedTabIds={pinnedTabIds}
                  togglePinTab={togglePinTab}
                  closeWithFallback={closeWithFallback}
                />
              )}

              {activeWorkspace === null && !isStandalone(section) && (
                <SectionHome section={section} connections={connections} onQuery={openDefaultQuery} />
              )}
              {databaseTabs.map((tab) => {
                const isTabActive = activeWorkspace === 'database' && activeDatabaseTabId === tab.id
                const keepAlive = isTabActive || recentHeavyIds.includes(tab.id)
                if (!keepAlive) return null
                const connection = connections.find((item) => item.id === tab.connectionId)
                const base = connection?.databases.find((item) => item.name === tab.databaseName)
                const schema = base?.schemas?.find((item) => item.name === tab.schemaName)
                const database = tab.schemaName
                  ? schema && {
                      ...base,
                      tables: schema.tables.map((table) => ({ ...table, schemaName: tab.schemaName }))
                    }
                  : base
                return connection && database ? (
                  <DatabaseTablesWorkspace
                    schemaName={tab.schemaName}
                    searchRequest={tab.searchRequest}
                    key={tab.id}
                    active={isTabActive}
                    connection={connection}
                    database={database}
                    onOpenTable={openTableData}
                    onDesignTable={designTable}
                    onCreateTable={(conn, db) => openTableDesigner(conn, db, tab.schemaName)}
                    onRenameTable={dialogActions.openRenameTableDialog}
                    onDeleteTable={(conn, db, tbl) => void tableOps.handleDeleteTable(conn, db, tbl)}
                    onTruncateTable={(conn, db, tbl) => void tableOps.handleTruncateTable(conn, db, tbl)}
                    onCopyTable={(conn, db, tbl, inc) => void tableOps.handleCopyTable(conn, db, tbl, inc)}
                    onSelectImportTable={(c, d) => dialogActions.openTablePicker(c, d, 'import')}
                    onSelectExportTable={(c, d) => dialogActions.openTablePicker(c, d, 'export')}
                    onGenerateSql={tableOps.handleGenerateSql}
                    onShowTableInfo={(conn, db, tbl) => void tableOps.handleShowTableInfo(conn, db, tbl)}
                    onCopySqlStatement={(conn, db, tbl, type) =>
                      void tableOps.handleCopySqlStatement(conn, db, tbl, type)
                    }
                    onExportDataDictionary={tableOps.handleExportDataDictionary}
                  />
                ) : isTabActive ? (
                  <div key={tab.id} className="workspace-loading">
                    该数据库已不可用，请重新选择连接。
                  </div>
                ) : null
              })}
              {tableDialogs.map((tab) => (
                <TableDialog
                  focusField={tab.focusField}
                  schemaName={tab.schemaName}
                  key={tab.id}
                  id={tab.id}
                  active={activeWorkspace === 'tables' && activeTableDialogId === tab.id}
                  connection={tab.connection}
                  database={tab.database}
                  table={tab.table}
                  onSaved={(tableName) => tableOps.handleTableSaved(tab.id, tableName)}
                />
              ))}
              {queryTabs.map((tab) => {
                const keepAlive =
                  tab.id === activeQueryId ||
                  !!protectedQueries[tab.id] ||
                  dirtyQueryIds.has(tab.id) ||
                  recentQueryIds.has(tab.id)
                if (!keepAlive) return null
                return (
                  <QueryWorkspace
                    key={tab.id}
                    tabId={tab.id}
                    active={activeWorkspace === 'queries' && activeQueryId === tab.id}
                    connections={connections}
                    context={tab.context}
                    onDatabaseChange={(connectionId, databaseName) =>
                      updateQueryDatabase(tab.id, connectionId, databaseName)
                    }
                  />
                )
              })}
              {tableDataTabs.map((tab) => {
                const isTabActive = activeWorkspace === 'data' && activeTableDataId === tab.id
                const isDirty = dirtyDataTabIds.has(tab.id)
                const keepAlive = isTabActive || isDirty || recentHeavyIds.includes(tab.id)
                if (!keepAlive) return null
                return (
                  <TableDataWorkspace
                    key={tab.id}
                    initialFilter={tab.initialFilter}
                    tabId={tab.id}
                    revision={tab.revision}
                    active={isTabActive}
                    connection={tab.connection}
                    database={tab.database}
                    table={tab.table}
                    onDesignTable={designTable}
                  />
                )
              })}
              {sshTerminalTabs.map((tab) =>
                tab.connection.engine === 'RDP' ? (
                  <RdpDesktopWorkspace
                    key={tab.id}
                    request={tab.request}
                    sessionId={tab.id}
                    active={activeWorkspace === 'terminal' && activeSshTerminalId === tab.id}
                    connection={tab.connection}
                  />
                ) : (
                  <SshTerminalWorkspace
                    key={tab.id}
                    request={tab.request}
                    sessionId={tab.id}
                    active={activeWorkspace === 'terminal' && activeSshTerminalId === tab.id}
                    connection={tab.connection}
                  />
                )
              )}
              {docTabs.map((tab) => {
                const isTabActive = activeWorkspace === 'doc' && activeDocId === tab.id
                const isDirty = docDraftStatus[tab.id] === 'saving' || docDraftStatus[tab.id] === 'error'
                const keepAlive = isTabActive || isDirty || recentHeavyIds.includes(tab.id)
                if (!keepAlive) return null
                return <DocumentWorkspace key={tab.id} tab={tab} active={isTabActive} />
              })}
            </main>
          </div>
          {showStatus && <StatusBar section={section} />}
          <AppDialogs tableOps={tableOps} />
          <ToastContainer toasts={toasts} dismiss={dismissToast} />
        </div>
      </QuerySaveProvider>
    </ToastProvider>
  )
}
export default App
