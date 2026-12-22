import { useInputDialog } from '../InputDialog'
import { useTerminalTabsStore } from '../../stores/tabs/useTerminalTabs'
import { statusLabel, identity } from '../ssh/model'
import { useCommands } from './commands'
import { getPreference, shortcutValue } from '../../stores/usePreferences'
import { useTabContextMenu } from '../../hooks/useTabContextMenu'
import TabContextMenuModal from './TabContextMenuModal'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { resourceSections } from './navigation'
import { sectionForKind } from '../../utils/workspace-sections'
import { Database, DotsThree, PushPin, Table, TerminalWindow, X, Plus, Desktop } from '@phosphor-icons/react'
import DocumentIcon from '../doc/DocumentIcon'
import {
  useTabStore,
  useTableDesignerTabsStore,
  useQueryTabsStore,
  useTableDataTabsStore
} from '../../stores'
import { hasOpenOverlay } from '../../stores/useOverlayStore'
export default function WorkspaceTabBar({
  section,
  onNew,
  activeWorkspace,
  activateWorkspaceTab,
  databaseTabs,
  activeDatabaseTabId,
  closeDatabaseOverview,
  tableDialogs,
  activeTableDialogId,
  closeTableDesigner,
  queryTabs,
  activeQueryId,
  closeQuery,
  tableDataTabs,
  activeTableDataId,
  closeTableData,
  sshTerminalTabs,
  activeSshTerminalId,
  closeSshTerminal,
  docTabs = [],
  activeDocId,
  closeDocTab,
  pinnedTabIds,
  togglePinTab,
  closeWithFallback
}) {
  const { showInputDialog, inputDialog } = useInputDialog()
  async function rename(item) {
    const alias = await showInputDialog({ title: '重命名会话', defaultValue: item.label, maxLength: 48 })
    if (alias)
      useTerminalTabsStore.setState((s) => ({
        sshTerminalTabs: s.sshTerminalTabs.map((t) => (t.id === item.id ? { ...t, alias } : t))
      }))
  }
  const newLabel = resourceSections.find((tool) => tool.key === section).action
  const dirtyTableTabs = useTableDesignerTabsStore((s) => s.dirtyTabs)
  const dirtyQueryIds = useQueryTabsStore((s) => s.dirtyQueryIds)
  const dirtyDataTabIds = useTableDataTabsStore((s) => s.dirtyDataTabIds)
  const tabOrder = useTabStore((s) => s.tabOrder)
  const reorderTabs = useTabStore((s) => s.reorderTabs)
  const [draggingTabId, setDraggingTabId] = useState(null)
  const [dragOverTabId, setDragOverTabId] = useState(null)
  const unifiedTabs = useMemo(() => {
    const raw = [
      ...databaseTabs.map((tab) => ({
        id: tab.id,
        kind: 'database',
        label: `数据表 · ${tab.databaseName}${tab.schemaName ? '.' + tab.schemaName : ''}`,
        title: `${tab.connectionName} / ${tab.databaseName}`,
        active: activeWorkspace === 'database' && activeDatabaseTabId === tab.id,
        pinned: pinnedTabIds.has(tab.id),
        dirty: false,
        className: 'database-overview-tab',
        close: () => closeDatabaseOverview(tab.id)
      })),
      ...tableDialogs.map((tab) => ({
        id: tab.id,
        kind: 'tables',
        label: tab.table ? `设计表 · ${tab.table.name}` : `新建表 · ${tab.database.name}`,
        title: `${tab.connection.name} / ${tab.database.name}${tab.table ? ` / ${tab.table.name}` : ''}`,
        active: activeWorkspace === 'tables' && activeTableDialogId === tab.id,
        pinned: pinnedTabIds.has(tab.id),
        dirty: dirtyTableTabs.has(tab.id),
        className: 'table-designer-tab',
        close: () => closeTableDesigner(tab.id)
      })),
      ...queryTabs.map((tab, index) => ({
        id: tab.id,
        kind: 'queries',
        label: tab.context.title || '查询 ' + (index + 1),
        namedQuery: Boolean(tab.context.savedQueryId),
        title: `${tab.context.connectionName || '未选择连接'} / ${tab.context.databaseName || '未选择数据库'}`,
        active: activeWorkspace === 'queries' && activeQueryId === tab.id,
        pinned: pinnedTabIds.has(tab.id),
        dirty: dirtyQueryIds.has(tab.id),
        className: 'query-document-tab',
        close: () => closeQuery(tab.id)
      })),
      ...tableDataTabs.map((tab) => ({
        id: tab.id,
        kind: 'data',
        label: tab.initialFilter ? tab.table.name + ' · 关联' : tab.table.name,
        title: `${tab.connection.name} / ${tab.database.name} / ${tab.table.name}`,
        active: activeWorkspace === 'data' && activeTableDataId === tab.id,
        pinned: pinnedTabIds.has(tab.id),
        dirty: dirtyDataTabIds.has(tab.id),
        className: 'table-data-tab',
        close: () => closeTableData(tab.id)
      })),
      ...sshTerminalTabs.map((tab) => ({
        duplicate:
          tab.connection.engine === 'SSH'
            ? () => useTerminalTabsStore.getState().createSshTerminal(tab.connection)
            : null,
        status: tab.sessionStatus || 'connecting',
        unread: tab.unread,
        id: tab.id,
        kind: 'terminal',
        desktop: tab.connection.engine === 'RDP',
        label:
          tab.connection.engine === 'RDP'
            ? `桌面 · ${tab.connection.name} · ${tab.number || 1}`
            : tab.alias || tab.connection.name + ' · ' + (tab.number || 1),
        title:
          tab.connection.engine === 'RDP'
            ? `RDP 远程桌面 / ${tab.connection.name}`
            : identity(tab.connection) + ' · ' + (statusLabel[tab.sessionStatus] || '连接中'),
        active: activeWorkspace === 'terminal' && activeSshTerminalId === tab.id,
        pinned: pinnedTabIds.has(tab.id),
        dirty: !!tab.edits?.length,
        className: 'ssh-terminal-tab',
        close: () => closeSshTerminal(tab.id)
      })),
      ...docTabs.map((tab) => {
        const isMarkdown = !tab.kind || tab.kind === 'markdown' || tab.kind==='code'
        const isDirty =
          isMarkdown &&
          (tab.savedContent !== undefined ? tab.content !== tab.savedContent : tab.content.trim().length > 0)
        return {
          id: tab.id,
          kind: 'doc',
          label: tab.title || '文档',
          title:
            tab.filePath ||
            [tab.connectionName, tab.databaseName].filter(Boolean).join(' / ') ||
            (tab.kind==='library'?'文档管理':tab.kind && tab.kind !== 'markdown' ? '本地文件' : 'Markdown 文档'),
          active: activeWorkspace === 'doc' && activeDocId === tab.id,
          pinned: pinnedTabIds.has(tab.id),
          dirty: isDirty,
          className: 'doc-tab',
          docKind: tab.kind,
          close: () => (closeDocTab ? closeDocTab(tab.id) : closeWithFallback('doc', tab.id))
        }
      })
    ]
    const orderMap = new Map(tabOrder.map((id, idx) => [id, idx]))
    return raw
      .filter((tab) => sectionForKind(tab.kind) === section)
      .sort((a, b) => {
        // 固定标签页始终前置排列
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        const orderA = orderMap.get(a.id)
        const orderB = orderMap.get(b.id)
        if (orderA !== undefined && orderB !== undefined) return orderA - orderB
        if (orderA !== undefined) return -1
        if (orderB !== undefined) return 1
        return 0
      })
  }, [
    section,
    databaseTabs,
    tableDialogs,
    queryTabs,
    tableDataTabs,
    sshTerminalTabs,
    docTabs,
    activeWorkspace,
    activeDatabaseTabId,
    activeTableDialogId,
    activeQueryId,
    activeTableDataId,
    activeSshTerminalId,
    activeDocId,
    pinnedTabIds,
    dirtyTableTabs,
    dirtyQueryIds,
    dirtyDataTabIds,
    tabOrder,
    closeDatabaseOverview,
    closeTableDesigner,
    closeQuery,
    closeTableData,
    closeSshTerminal,
    closeDocTab,
    closeWithFallback
  ])
  const { menu, index, openTabContextMenu, closeTabs, run, confirmDialog } = useTabContextMenu(unifiedTabs)
  const selected = unifiedTabs.find((t) => t.active)
  const moveTab = (step) => {
    if (!unifiedTabs.length) return
    const tab = unifiedTabs[(unifiedTabs.indexOf(selected) + step + unifiedTabs.length) % unifiedTabs.length]
    activateWorkspaceTab({ id: tab.id, kind: tab.kind })
  }
  useCommands(true, {
    prev: () => moveTab(-1),
    next: () => moveTab(1),
    close: () => selected && !selected.pinned && closeTabs([selected]),
    closeOthers: () => closeTabs(unifiedTabs.filter((t) => !t.active && !t.pinned)),
    closeAll: () => closeTabs(unifiedTabs.filter((t) => !t.pinned)),
    pin: () => selected && togglePinTab(selected.id)
  })
  useEffect(() => {
    const onKey = (event) => {
      if (
        event.defaultPrevented ||
        shortcutValue(event) !== getPreference('keyClose') ||
        hasOpenOverlay()
      )
        return
      const tab = unifiedTabs.find((item) => item.active)
      if (!tab) return
      event.preventDefault()
      if (!tab.pinned) closeTabs([tab])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [unifiedTabs, closeTabs])
  const [showTabOverflow, setShowTabOverflow] = useState(false)
  useEffect(() => {
    if (!showTabOverflow) return
    const close = () => setShowTabOverflow(false)
    const escape = (e) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', escape)
    }
  }, [showTabOverflow])
  const allTabIds = useMemo(() => unifiedTabs.map((t) => t.id), [unifiedTabs])
  const tabsContainerRef = useRef(null)
  const activeTabId = unifiedTabs.find((item) => item.active)?.id
  useLayoutEffect(() => {
    const container = tabsContainerRef.current
    const tab = container?.querySelector('.home-tab.active')
    if (!tab) return
    // Only pan the tab strip. scrollIntoView also scrolls ancestor containers.
    const bounds = container.getBoundingClientRect()
    const rect = tab.getBoundingClientRect()
    if (rect.left < bounds.left || rect.width > bounds.width) {
      container.scrollLeft += rect.left - bounds.left
    } else if (rect.right > bounds.right) {
      container.scrollLeft += rect.right - bounds.right
    }
  }, [activeTabId, pinnedTabIds, tabOrder])
  const handleTabsWheel = (e) => {
    if (e.deltaY !== 0 && tabsContainerRef.current) {
      tabsContainerRef.current.scrollLeft += e.deltaY
    }
  }
  const renderTabIcon = (item) => {
    if (item.kind === 'queries') return <TerminalWindow />
    if (item.kind === 'data') return <Table />
    if (item.kind === 'terminal') return item.desktop ? <Desktop /> : <TerminalWindow />
    if (item.kind === 'doc') return <DocumentIcon kind={item.docKind} />
    return <Database />
  }
  const [menuPos, setMenuPos] = useState({ top: 110, right: 16 })
  const handleToggleOverflow = (event) => {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    setMenuPos({
      top: rect.bottom + 4,
      right: Math.max(12, window.innerWidth - rect.right)
    })
    setShowTabOverflow((current) => !current)
  }
  if (!unifiedTabs.length) return null
  return (
    <div className="workspace-tabbar">
      {inputDialog}
      {confirmDialog}
      <TabContextMenuModal
        tabContextMenu={menu}
        contextMenuTabs={unifiedTabs}
        contextMenuTabIndex={index}
        onRunTabContextAction={run}
      />
      <div
        ref={tabsContainerRef}
        className="content-tabs table-designer-window-tabs query-window-tabs"
        role="tablist"
        onWheel={handleTabsWheel}
      >
        {unifiedTabs.map((item) => (
          <div
            className={`home-tab query-tab ${item.className}${item.pinned ? ' pinned' : ''}${item.active ? ' active' : ''}${draggingTabId === item.id ? ' dragging' : ''}${dragOverTabId === item.id ? ' drag-over' : ''}`}
            key={item.id}
            role="tab"
            aria-selected={item.active}
            tabIndex={0}
            title={item.title}
            draggable
            onDragStart={(event) => {
              setDraggingTabId(item.id)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', item.id)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              if (
                draggingTabId &&
                draggingTabId !== item.id &&
                pinnedTabIds.has(draggingTabId) === item.pinned
              ) {
                setDragOverTabId(item.id)
              }
            }}
            onDragLeave={() => {
              if (dragOverTabId === item.id) setDragOverTabId(null)
            }}
            onDrop={(event) => {
              event.preventDefault()
              const sourceId = draggingTabId || event.dataTransfer.getData('text/plain')
              if (sourceId && sourceId !== item.id) {
                reorderTabs(sourceId, item.id, allTabIds)
              }
              setDraggingTabId(null)
              setDragOverTabId(null)
            }}
            onDragEnd={() => {
              setDraggingTabId(null)
              setDragOverTabId(null)
            }}
            onContextMenu={(event) => openTabContextMenu(event, { id: item.id, kind: item.kind })}
            onClick={() => activateWorkspaceTab({ id: item.id, kind: item.kind })}
            onDoubleClick={(event) => {
              if (item.duplicate && !event.target.closest('button')) return void rename(item)
              if (!item.pinned && !event.target.closest('button') && getPreference('doubleClose'))
                closeTabs([item])
            }}
            onAuxClick={(event) => {
              // 3.3.2 鼠标中键点击关闭（固定标签页锁定关闭）
              if (event.button === 1) {
                event.preventDefault()
                event.stopPropagation()
                if (!item.pinned) {
                  closeTabs([item])
                }
              }
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                activateWorkspaceTab({ id: item.id, kind: item.kind })
              }
            }}
          >
            {renderTabIcon(item)}
            <span translate={item.namedQuery ? 'no' : undefined}>
              {item.status && <i className={'nx-ssh-dot ' + item.status} />}
              {item.label}
              {item.unread ? ' •' : ''}
            </span>
            {item.dirty && <i className="tab-unsaved-dot" title="存在未保存修改" aria-label="未保存修改" />}
            <button
              type="button"
              className="tab-pin-btn"
              title={item.pinned ? '取消固定标签页' : '固定标签页'}
              onClick={(event) => {
                event.stopPropagation()
                togglePinTab(item.id)
              }}
            >
              <PushPin weight={item.pinned ? 'fill' : 'regular'} />
            </button>
            {!item.pinned && (
              <button
                type="button"
                className="tab-close-btn"
                onClick={(event) => {
                  event.stopPropagation()
                  closeTabs([item])
                }}
                aria-label={`关闭 ${item.label}`}
              >
                <X />
              </button>
            )}
          </div>
        ))}
        <button className="nx-add-tab" type="button" onClick={onNew} title={newLabel} aria-label={newLabel}>
          <Plus />
        </button>
      </div>
      <div className="workspace-tab-overflow-host">
        <button
          type="button"
          className={`workspace-tab-more${showTabOverflow ? ' active' : ''}`}
          title={`${unifiedTabs.length} 个已打开的页面`}
          aria-label="显示所有打开的页面"
          aria-expanded={showTabOverflow}
          onClick={handleToggleOverflow}
        >
          <DotsThree weight="bold" />
          <span>{unifiedTabs.length}</span>
        </button>
        {showTabOverflow &&
          createPortal(
            <div
              className="workspace-tab-overflow-menu"
              style={{ top: menuPos.top, right: menuPos.right }}
              onClick={(event) => event.stopPropagation()}
            >
              <header>
                <strong>打开的页面</strong>
                <span>{unifiedTabs.length}</span>
              </header>
              <div>
                {unifiedTabs.map((item) => (
                  <div
                    className="workspace-tab-overflow-item"
                    key={item.id}
                    onContextMenu={(event) => openTabContextMenu(event, { id: item.id, kind: item.kind })}
                  >
                    <button
                      type="button"
                      className={`workspace-tab-overflow-open${item.active ? ' active' : ''}`}
                      title={item.label}
                      onClick={() => {
                        activateWorkspaceTab({ id: item.id, kind: item.kind })
                        setShowTabOverflow(false)
                      }}
                    >
                      {renderTabIcon(item)}
                      <span translate={item.namedQuery ? 'no' : undefined}>
                        {item.status && <i className={'nx-ssh-dot ' + item.status} />}
                        {item.label}
                        {item.unread ? ' •' : ''}
                      </span>
                      {item.dirty && <i className="tab-unsaved-dot" title="存在未保存修改" />}
                    </button>
                    {!item.pinned && (
                      <button
                        type="button"
                        className="workspace-tab-overflow-close"
                        title="关闭页面"
                        aria-label={`关闭 ${item.label}`}
                        onClick={() => closeTabs([item])}
                      >
                        <X />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>,
            document.body
          )}
      </div>
    </div>
  )
}
