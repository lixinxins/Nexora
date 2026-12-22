import { isMock } from '@/services/backend'
import {
  useConnectionStore,
  useUIStore,
  useTerminalTabsStore,
  useDocTabsStore,
  useTableDataTabsStore,
  useDatabaseTabsStore,
  useTableDesignerTabsStore,
  useQueryTabsStore,
  useTabStore
} from '../../stores'
import { isRemote, isStandalone } from '../../utils/workspace-sections'

function DatabaseStatus() {
  const kind = useTabStore((s) => s.activeWorkspace)
  const dataId = useTableDataTabsStore(
    (s) => s.tableDataTabs.find((tab) => tab.id === s.activeTableDataId)?.connection.id
  )
  const dbId = useDatabaseTabsStore(
    (s) => s.databaseTabs.find((tab) => tab.id === s.activeDatabaseTabId)?.connectionId
  )
  const designerId = useTableDesignerTabsStore(
    (s) => s.tableDialogs.find((tab) => tab.id === s.activeTableDialogId)?.connection.id
  )
  const queryId = useQueryTabsStore(
    (s) => s.queryTabs.find((tab) => tab.id === s.activeQueryId)?.context.connectionId
  )
  const id = { data: dataId, database: dbId, tables: designerId, queries: queryId }[kind]
  const connection = useConnectionStore((s) =>
    id != null ? s.connections.find((c) => c.id === id) : s.connections.find((c) => !isRemote(c) && c.open)
  )
  return (
    <>
      <span title={connection?.name}>
        <i className={connection?.open ? 'online' : ''} />
        {connection?.open ? '已连接' : '未连接'}
      </span>
      {connection && <span>{connection.engine}</span>}
      <span>{isMock ? '模拟模式' : '桌面服务'}</span>
    </>
  )
}
function RemoteStatus() {
  const count = useTerminalTabsStore((s) => s.sshTerminalTabs.reduce((sum, t) => sum + (t.paneCount || 1), 0))
  return (
    <>
      <span>
        <i className={count ? 'online' : ''} />
        {count} 个会话
      </span>
      <span>{isMock ? '模拟模式' : '桌面服务'}</span>
    </>
  )
}
function DocumentStatus() {
  const status = useDocTabsStore((s) => s.draftStatus[s.activeDocId])
  const count = useDocTabsStore((s) => s.documents.filter(d=>!d.trashedAt).length)
  const active = useTabStore((s) => s.activeWorkspace)
  return (
    <>
      <span>{count} 个文档</span>
      {active && status && (
        <span>{status === 'error' ? '保存失败' : status === 'saving' ? '正在保存' : '已保存'}</span>
      )}
    </>
  )
}
export default function StatusBar({ section }) {
  const charset = useUIStore((s) => s.statusInfo.charset)
  if (isStandalone(section)) return null
  return (
    <footer className="nx-status" aria-label="状态栏">
      {section === 'doc' ? <DocumentStatus /> : section === 'ssh' ? <RemoteStatus /> : <DatabaseStatus />}
      <span className="nx-encoding">{charset || 'UTF-8'}</span>
    </footer>
  )
}
