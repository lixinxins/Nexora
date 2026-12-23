import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { CircleNotch } from '@phosphor-icons/react'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { useOverlayLock } from '../stores/useOverlayStore'
import TableMaintenanceDialog from './TableMaintenanceDialog'
import { useInputDialog } from './InputDialog'
import SidebarMenu from './sidebar/SidebarMenu'
import { useTabStore } from '../stores/useTabStore'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useTerminalTabsStore } from '../stores/tabs/useTerminalTabs'
import { useQueryTabsStore } from '../stores/tabs/useQueryTabs'
import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useTableDesignerTabsStore } from '../stores/tabs/useTableDesignerTabs'
import { useDialogStore } from '../stores/useDialogStore'
import { useTableOperations } from '../hooks/useTableOperations'
import { useConfirmDialog } from './ConfirmDialog'
import { useToast } from '../contexts/ToastContext'
import { getCommandsForKind } from './sidebar-menu/command-registry'
function DatabaseDeletionProgress({ operation }) {
  const panel = useRef(null)
  const [seconds, setSeconds] = useState(0)
  useOverlayLock()
  useDialogFocus(panel, () => {})
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - operation.started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [operation.started])
  return createPortal(
    <div className="confirm-dialog-backdrop">
      <section className="confirm-dialog" ref={panel} tabIndex={-1} role="dialog" aria-modal="true"
        aria-labelledby="database-delete-title" onKeyDown={event => {
          if (event.key === 'Tab') event.preventDefault()
        }}>
        <div className="confirm-dialog-icon">
          <CircleNotch className="database-load-spinner" />
        </div>
        <div className="confirm-dialog-copy">
          <h2 id="database-delete-title" role="status">
            {operation.refreshing ? '删除成功，正在刷新数据库列表…' : '正在删除数据库…'}
          </h2>
          <p className="confirm-dialog-message">{operation.connection} / {operation.name}</p>
          <p className="confirm-dialog-detail">已用时 {seconds} 秒</p>
        </div>
      </section>
    </div>,
    document.body
  )
}

export default function SidebarContextMenu({
  connectionGroups,
  onToggleConnectionFromMenu,
  onAssignGroup,
  collapsedConnectionGroups,
  onExpandConnectionGroup,
  onCollapseConnectionGroup,
  onExpandAllGroups,
  onCollapseAllGroups,
  onRefreshConnections
}) {
  const [maintenance, setMaintenance] = useState(null)
  const [minimized, setMinimized] = useState(false)
  const menu = useSidebarStore((s) => s.contextMenu)
  const sidebarActions = useSidebarStore((s) => s.actions)
  const deletion = useConnectionStore((s) => s.databaseDeletion)
  const connActions = useConnectionStore((s) => s.actions)
  const openSshTerminal = useTerminalTabsStore((s) => s.openSshTerminal)
  const createSshTerminal = useTerminalTabsStore((s) => s.createSshTerminal)
  const sshTerminalTabs = useTerminalTabsStore((s) => s.sshTerminalTabs)
  const closeSshTerminal = useTerminalTabsStore((s) => s.closeSshTerminal)
  const addQueryTab = useQueryTabsStore((s) => s.addQueryTab)
  const openTableData = useTableDataTabsStore((s) => s.openTableData)
  const designTable = useTableDesignerTabsStore((s) => s.designTable)
  const openTableDesigner = useTableDesignerTabsStore((s) => s.openTableDesigner)
  const dialogActions = useDialogStore((s) => s.actions)
  const tableOps = useTableOperations()
  const { confirm, confirmDialog } = useConfirmDialog()
  const { showToast } = useToast()
  const { showInputDialog, inputDialog } = useInputDialog()
  if (deletion) return <DatabaseDeletionProgress operation={deletion} />
  const dialogs = (
    <>
      {confirmDialog}
      {tableOps.confirmDialog}
      {inputDialog}
      {maintenance && (
        <TableMaintenanceDialog
          {...maintenance}
          minimized={minimized}
          onMinimize={() => setMinimized(true)}
          onRestore={() => { sidebarActions.setContextMenu(null); setMinimized(false) }}
          onClose={() => setMaintenance(null)}
        />
      )}
    </>
  )
  if (!menu || (maintenance && !minimized) || confirmDialog || tableOps.confirmDialog || inputDialog) return dialogs
  const close = () => {
    if (useSidebarStore.getState().contextMenu === menu) sidebarActions.setContextMenu(null)
  }
  // 构建命令上下文
  const ctx = {
    menu,
    close,
    onToggleConnectionFromMenu,
    onAssignGroup,
    collapsedConnectionGroups,
    onExpandConnectionGroup,
    onCollapseConnectionGroup,
    onExpandAllGroups,
    onCollapseAllGroups,
    onRefreshConnections,
    connActions,
    dialogActions,
    openTool: (mode, input) => {
      const tabs = useTabStore.getState()
      if (tabs.activeSection === 'database') tabs.openTool(mode, input)
    },
    sidebarActions,
    tableOps,
    openMaintenance: (target) => {
      if (maintenance) showToast('info', '请先查看并关闭上一次维护报告')
      else setMaintenance(target)
      setMinimized(false)
    },
    addQueryTab,
    openTableData,
    designTable,
    openTableDesigner,
    openSshTerminal,
    createSshTerminal,
    closeSshTerminal,
    sshTerminalTabs,
    connectionGroups,
    confirm,
    showInputDialog,
    showToast
  }
  ctx.runCommand = async (command) => {
    close()
    try {
      const result = await command.execute(menu, ctx)
      if (result?.success === false && !result.canceled) showToast('error', result.message || '操作失败')
    } catch (error) {
      showToast('error', error.message || '操作失败')
    }
  }
  const visible = getCommandsForKind(menu.kind, ctx).filter((cmd) => cmd && cmd.visible?.(menu) !== false)
  const commands = visible.filter(
    (cmd, i) =>
      cmd.label !== '__separator__' ||
      (i > 0 && i < visible.length - 1 && visible[i - 1].label !== '__separator__')
  )
  return (
    <>
      <SidebarMenu
        key={[menu.kind, menu.x, menu.y].join(':')}
        menu={menu}
        commands={commands}
        onRun={ctx.runCommand}
      />
      {dialogs}
    </>
  )
}
