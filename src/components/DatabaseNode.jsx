import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useTabStore } from '../stores/useTabStore'
import { backend } from '@/services/backend'
import React, { useEffect, useState } from 'react'
import { CaretDown, CaretRight, CircleNotch, Folder } from '@phosphor-icons/react'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useDatabaseTabsStore } from '../stores/tabs/useDatabaseTabs'
import { useUIStore } from '../stores/useUIStore'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useToast } from '../contexts/ToastContext'
import { invalidateCache } from '../utils/request-cache'
import TableNode from './TableNode'
import SavedQueryGroup from './sidebar/SavedQueryGroup'
import SchemaNode from './SchemaNode'
import { getObjectGroupIcon } from './SidebarIcons'
import AnimatedCollapse from './sidebar/AnimatedCollapse'
import SearchHighlight from './sidebar/SearchHighlight'
const BATCH_SIZE = 200
const DatabaseNode = React.memo(function DatabaseNode({ connection, database, databaseKey, treeConfig }) {
  const databaseExpanded = useSidebarStore((s) => s.expandedDatabases.has(databaseKey))
  const databaseLoading = useSidebarStore((s) => s.loadingDatabases.has(databaseKey))
  const databaseEmpty = useSidebarStore((s) => s.loadedEmptyDatabases.has(databaseKey))
  const expandedGroups = useSidebarStore((s) => s.expandedGroups)
  const sidebarActions = useSidebarStore((s) => s.actions)
  const openDatabaseOverview = useDatabaseTabsStore((s) => s.openDatabaseOverview)
  const uiActions = useUIStore((s) => s.actions)
  const { showToast } = useToast()
  const isSelected = useSidebarStore((state) => state.selectedTable === databaseKey)
  const tables = database.tables
  const [visibleTableLimit, setVisibleTableLimit] = useState(BATCH_SIZE)
  const tableGroupKey = `${databaseKey}:tables`
  const queryGroupKey = databaseKey + ':queries'
  const tableGroupExpanded = expandedGroups.has(tableGroupKey)
  useEffect(() => {
    if (!tableGroupExpanded) {
      setVisibleTableLimit(BATCH_SIZE)
    }
  }, [tableGroupExpanded])
  const databaseHasMetadata = () => {
    if (database.schemas && database.schemas.length > 0) {
      return database.schemas.some((s) => s.tables.some((t) => t.columns && t.columns.length > 0))
    }
    if (database.tables && database.tables.length > 0) {
      return database.tables.some((t) => t.columns && t.columns.length > 0)
    }
    return false
  }
  const handleDatabaseClick = async (toggleOnly = false) => {
    if (useSidebarStore.getState().loadingDatabases.has(databaseKey)) return
    sidebarActions.setSelectedTable(databaseKey)
    sidebarActions.setFocusedConnectionId(connection.id)
    uiActions.setFocusedItem({
      connectionName: connection.name,
      databaseName: database.name,
      engine: connection.engine
    })
    if (databaseExpanded) {
      if (toggleOnly) toggleDatabase()
      else openDatabaseOverview(connection, database)
      return
    }
    const needsLoading = !databaseHasMetadata() && !databaseEmpty
    if (!needsLoading) {
      toggleDatabase()
      if (!toggleOnly) openDatabaseOverview(connection, database)
      return
    }
    const previousTabs = useTabStore.getState()
    sidebarActions.setLoadingDatabases((current) =>
      current.has(databaseKey) ? current : new Set(current).add(databaseKey)
    )
    try {
      const loaded =
        (await sidebarActions.loadDatabaseDetail(connection, database)) ?? (await recoverConnection())
      if (!loaded) {
        // 不能静默返回：此前主进程连接被关闭时这里直接 return，表现为「点击数据库毫无反应」
        showToast('error', '无法读取数据库结构，请重新打开该连接后重试')
        return
      }
      sidebarActions.setLoadedEmptyDatabases((current) =>
        current.has(databaseKey) ? current : new Set(current).add(databaseKey)
      )
      sidebarActions.setExpandedDatabases((current) => new Set(current).add(databaseKey))
      const tabs = useTabStore.getState()
      if (
        !toggleOnly &&
        useSidebarStore.getState().selectedTable === databaseKey &&
        tabs.activeSection === 'database' &&
        previousTabs.activeWorkspace === tabs.activeWorkspace &&
        previousTabs.lruTabIds === tabs.lruTabIds
      ) {
        openDatabaseOverview(loaded.connection, loaded.database)
      }
    } finally {
      sidebarActions.setLoadingDatabases((current) => {
        const next = new Set(current)
        next.delete(databaseKey)
        return next
      })
    }
  }
  /**
   * 自愈：渲染层记录的 open 状态可能已过期（例如主进程连接被外部关闭），
   * 此时重新打开连接、刷新连接信息并重试一次读取数据库详情。
   */
  const recoverConnection = async () => {
    try {
      const reopened = await backend.connections.open(connection.id)
      if (!reopened.success) return null
      invalidateCache(`db-meta:${connection.id}:${database.name}`)
      await useConnectionStore.getState().actions.refreshConnection(connection.id)
      return await sidebarActions.loadDatabaseDetail(connection, database)
    } catch {
      return null
    }
  }
  const toggleDatabase = () => {
    sidebarActions.setExpandedDatabases((current) => {
      const next = new Set(current)
      next.has(databaseKey) ? next.delete(databaseKey) : next.add(databaseKey)
      return next
    })
  }
  const toggleGroup = (groupKey) => {
    sidebarActions.setExpandedGroups((current) => {
      const next = new Set(current)
      next.has(groupKey) ? next.delete(groupKey) : next.add(groupKey)
      return next
    })
  }
  const openDatabaseContextMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    sidebarActions.setSelectedTable(databaseKey)
    sidebarActions.setContextMenu({
      kind: 'database',
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey
    })
  }
  const openTableGroupContextMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    sidebarActions.setContextMenu({
      kind: 'tableGroup',
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey
    })
  }
  const openObjectGroupContextMenu = (event, groupKey, groupLabel) => {
    event.preventDefault()
    event.stopPropagation()
    sidebarActions.setContextMenu({
      kind: 'objectGroup',
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey,
      groupKey,
      groupLabel
    })
  }
  const openObjectContextMenu = (event, groupKey, groupLabel, objectName) => {
    event.preventDefault()
    event.stopPropagation()
    sidebarActions.setContextMenu({
      kind: 'object',
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey,
      groupKey,
      groupLabel,
      objectName
    })
  }
  const displayedTables = tables.length > visibleTableLimit ? tables.slice(0, visibleTableLimit) : tables
  const remainingTableCount = Math.max(0, tables.length - displayedTables.length)
  return (
    <div className="database-node">
      <div className="tree-row-container">
        <button
          type="button"
          className={`tree-row tree-root${isSelected ? ' selected' : ''}`}
          aria-expanded={databaseExpanded}
          aria-busy={databaseLoading}
          aria-disabled={databaseLoading}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(
              'application/x-nexora-database',
              JSON.stringify({ connectionId: connection.id, databaseName: database.name })
            )
            event.dataTransfer.effectAllowed = 'copy'
          }}
          onKeyDown={(event) => {
            if (event.key === ' ') {
              event.preventDefault()
              sidebarActions.setSelectedTable(databaseKey)
            }
            if (event.key === 'ArrowRight' && !databaseExpanded) {
              event.preventDefault()
              void handleDatabaseClick(true)
            }
            if (event.key === 'ArrowLeft' && databaseExpanded) {
              event.preventDefault()
              toggleDatabase()
            }
          }}
          onFocus={() => sidebarActions.setSelectedTable(databaseKey)}
          onClick={(event) => {
            if (event.detail < 2) void handleDatabaseClick()
          }}
          onContextMenu={openDatabaseContextMenu}
        >
          <span
            className="table-expand-control"
            role="button"
            tabIndex={0}
            aria-label={databaseExpanded ? '收起数据库' : '展开数据库'}
            onClick={(event) => {
              event.stopPropagation()
              if (event.detail < 2) void handleDatabaseClick(true)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                void handleDatabaseClick(true)
              }
            }}
          >
            {databaseLoading ? (
              <CircleNotch className="database-load-spinner" />
            ) : databaseExpanded ? (
              <CaretDown />
            ) : (
              <CaretRight />
            )}
          </span>
          <Folder />
          <span className="tree-name sidebar-selectable-name" title={database.name}>
            <SearchHighlight text={database.name} />
          </span>
        </button>
      </div>

      <AnimatedCollapse open={databaseExpanded}>
        <div className="database-objects">
          {database.schemas && database.schemas.length > 0 ? (
            database.schemas.map((schema) => (
              <SchemaNode
                key={`${databaseKey}:schema:${schema.name}`}
                connection={connection}
                database={database}
                databaseKey={databaseKey}
                schema={schema}
                treeConfig={treeConfig}
              />
            ))
          ) : (
            <>
              {/* Tables group (超过 200 张表自动分批渲染避免主线程卡顿) */}
              <div className="object-group">
                <button
                  type="button"
                  className="tree-row tree-section"
                  aria-expanded={tableGroupExpanded}
                  onClick={() => toggleGroup(tableGroupKey)}
                  onContextMenu={openTableGroupContextMenu}
                >
                  {tableGroupExpanded ? <CaretDown /> : <CaretRight />}
                  <Folder />
                  <span className="tree-label">{treeConfig.itemLabel}</span>
                  <span title={`共 ${tables.length} 个对象`}>{tables.length}</span>
                </button>
                {tableGroupExpanded &&
                  displayedTables.map((table) => (
                    <TableNode
                      visibleTables={displayedTables}
                      key={table.name}
                      connection={connection}
                      database={database}
                      databaseKey={databaseKey}
                      table={table}
                      tableGroups={treeConfig.tableGroups}
                    />
                  ))}
                {tableGroupExpanded && remainingTableCount > 0 && (
                  <div className="tree-batch-load-more">
                    <button
                      type="button"
                      className="tree-batch-btn"
                      onClick={() => setVisibleTableLimit((cur) => cur + BATCH_SIZE)}
                    >
                      加载更多（剩余 {remainingTableCount} 张）
                    </button>
                    <button
                      type="button"
                      className="tree-batch-btn subtle"
                      onClick={() => setVisibleTableLimit(tables.length)}
                    >
                      全部展开
                    </button>
                  </div>
                )}
              </div>

              {/* Object groups (views, procedures, functions, etc.) */}
              {treeConfig.groups.map((group) => {
                const groupKey = `${databaseKey}:${group.key}`
                const groupExpanded = expandedGroups.has(groupKey)
                const objects = database[group.key] ?? []
                return (
                  <div className="object-group" key={groupKey}>
                    <button
                      type="button"
                      className="tree-row tree-section"
                      aria-expanded={groupExpanded}
                      onClick={() => toggleGroup(groupKey)}
                      onContextMenu={(event) => openObjectGroupContextMenu(event, group.key, group.label)}
                    >
                      {groupExpanded ? <CaretDown /> : <CaretRight />}
                      <Folder />
                      <span className="tree-label">{group.label}</span>
                      <span title={`共 ${objects.length} 个对象`}>{objects.length}</span>
                    </button>
                    {groupExpanded &&
                      objects.map((objectName) => (
                        <button
                          type="button"
                          className="tree-row tree-leaf"
                          key={`${groupKey}:${objectName}`}
                          onClick={(event) => {
                            if (event.detail > 1) return
                            if (['views', 'materializedViews'].includes(group.key))
                              useTableDataTabsStore.getState().openTableData(connection, database, {
                                name: objectName,
                                columns: [],
                                isView: true,
                                schemaName: undefined
                              })
                            else openObjectContextMenu(event, group.key, group.label, objectName)
                          }}
                          onContextMenu={(event) =>
                            openObjectContextMenu(event, group.key, group.label, objectName)
                          }
                        >
                          {getObjectGroupIcon(group.key)}
                          <span className="tree-label" title={objectName}>
                            <SearchHighlight text={objectName} />
                          </span>
                        </button>
                      ))}
                  </div>
                )
              })}
            </>
          )}
          <SavedQueryGroup
            connection={connection}
            database={database}
            expanded={expandedGroups.has(queryGroupKey)}
            onToggle={() => toggleGroup(queryGroupKey)}
          />
        </div>
      </AnimatedCollapse>
    </div>
  )
})
export default DatabaseNode
