import React from 'react'
import { usePreference } from '../stores/usePreferences'
import { CaretDown, CaretRight, Columns, Key } from '@phosphor-icons/react'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useUIStore } from '../stores/useUIStore'
import { getTableGroupIcon, getTableIcon } from './SidebarIcons'
import AnimatedCollapse from './sidebar/AnimatedCollapse'
import SearchHighlight from './sidebar/SearchHighlight'
const TableNode = React.memo(function TableNode({
  connection,
  database,
  databaseKey,
  table,
  tableGroups,
  visibleTables,
  schemaName
}) {
  const tableKey = `${databaseKey}:${schemaName ? `schema:${schemaName}:` : ''}table:${table.name}`
  const fieldComments = usePreference('fieldComments')
  const tableExpanded = useSidebarStore((s) => s.expandedTables.has(tableKey))
  const scope = JSON.stringify([connection.id, database.name, schemaName])
  const isSelected = useSidebarStore((s) =>
    s.tableSelection?.scope === scope ? s.tableSelection.names.has(table.name) : s.selectedTable === tableKey
  )
  const expandedTableGroups = useSidebarStore((s) => s.expandedTableGroups)
  const sidebarActions = useSidebarStore((s) => s.actions)
  const select = (mode) => sidebarActions.selectTables(scope, table.name, visibleTables, mode)
  const openTableData = useTableDataTabsStore((s) => s.openTableData)
  const uiActions = useUIStore((s) => s.actions)
  const toggleTable = () => {
    sidebarActions.setExpandedTables((current) => {
      const next = new Set(current)
      next.has(tableKey) ? next.delete(tableKey) : next.add(tableKey)
      return next
    })
  }
  const toggleTableGroup = (groupKey, key) => {
    sidebarActions.setExpandedTableGroups((current) => {
      const next = new Set(current)
      if (key === 'columns') {
        const closedKey = `${groupKey}:closed`
        next.has(closedKey) ? next.delete(closedKey) : next.add(closedKey)
      } else {
        next.has(groupKey) ? next.delete(groupKey) : next.add(groupKey)
      }
      return next
    })
  }
  const openContextMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    const selection = useSidebarStore.getState().tableSelection
    const keep = selection?.scope === scope && selection.names.has(table.name)
    if (!keep) select('single')
    const selected = keep
      ? visibleTables.filter((t) => selection.names.has(t.name)).map((t) => ({ ...t, schemaName }))
      : []
    sidebarActions.setContextMenu({
      kind: 'table',
      selected,
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey,
      table,
      schemaName
    })
  }
  return (
    <div className="table-node">
      <div className="tree-row-container">
        <button
          type="button"
          className={`tree-row tree-leaf table-row${isSelected ? ' selected' : ''}`}
          aria-expanded={tableExpanded}
          aria-pressed={isSelected}
          title="点击打开，Ctrl / ⌘ 多选，Shift 连选"
          onMouseDown={(event) => {
            if (event.shiftKey || event.metaKey || event.ctrlKey) event.preventDefault()
          }}
          onKeyDown={(event) => {
            if (event.key === ' ') {
              event.preventDefault()
              select('toggle')
            }
            if (
              (event.key === 'ArrowRight' && !tableExpanded) ||
              (event.key === 'ArrowLeft' && tableExpanded)
            ) {
              event.preventDefault()
              toggleTable()
            }
          }}
          onFocus={() => {
            if (!useSidebarStore.getState().tableSelection) sidebarActions.setSelectedTable(tableKey)
          }}
          onClick={(event) => {
            if (event.shiftKey || event.ctrlKey || event.metaKey) {
              select(event.shiftKey ? 'range' : 'toggle')
              return
            }
            if (event.detail > 1) return
            sidebarActions.setFocusedConnectionId(connection.id)
            uiActions.setFocusedItem({
              connectionName: connection.name,
              databaseName: database.name,
              tableName: table.name,
              engine: connection.engine
            })
            select('single')
            openTableData(connection, database, { ...table, schemaName })
          }}
          onContextMenu={openContextMenu}
        >
          <span
            className="table-expand-control"
            role="button"
            tabIndex={0}
            aria-label={tableExpanded ? '收起表结构' : '展开表结构'}
            onClick={(event) => {
              event.stopPropagation()
              if (event.detail < 2) toggleTable()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                event.stopPropagation()
                toggleTable()
              }
            }}
          >
            {tableExpanded ? <CaretDown /> : <CaretRight />}
          </span>
          {getTableIcon()}
          <span className="tree-label" title={table.name}>
            <SearchHighlight text={table.name} />
          </span>
        </button>
      </div>
      <AnimatedCollapse open={tableExpanded}>
        <div className="table-groups">
          {tableGroups.map((tableGroup) => {
            const tableGroupKey = `${tableKey}:${tableGroup.key}`
            const tableGroupExpanded =
              tableGroup.key === 'columns'
                ? !expandedTableGroups.has(`${tableGroupKey}:closed`)
                : expandedTableGroups.has(tableGroupKey)
            const rawObjects =
              tableGroup.key === 'columns' ? table.columns?.map((c) => c.name) : table[tableGroup.key]
            const tableObjects = rawObjects ?? []
            const columnsList = table.columns ?? []
            return (
              <div className="table-object-group" key={tableGroupKey}>
                <button
                  type="button"
                  className="tree-row table-section"
                  aria-expanded={tableGroupExpanded}
                  onClick={() => toggleTableGroup(tableGroupKey, tableGroup.key)}
                  onContextMenu={(event) => {
                    if (!['indexes', 'triggers'].includes(tableGroup.key)) return
                    event.preventDefault()
                    event.stopPropagation()
                    sidebarActions.setContextMenu({
                      kind: 'objectGroup',
                      x: event.clientX,
                      y: event.clientY,
                      connection,
                      database,
                      databaseKey,
                      schemaName,
                      table,
                      groupKey: tableGroup.key,
                      groupLabel: tableGroup.label
                    })
                  }}
                >
                  {tableGroupExpanded ? <CaretDown /> : <CaretRight />}
                  {getTableGroupIcon(tableGroup.key)}
                  <span className="tree-label">{tableGroup.label}</span>
                  <span>{tableGroup.key === 'columns' ? columnsList.length : tableObjects.length}</span>
                </button>
                {tableGroupExpanded &&
                  tableGroup.key === 'columns' &&
                  columnsList.map((col) => (
                    <div
                      className="tree-row table-object table-column-leaf"
                      key={`${tableGroupKey}:${col.name}`}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        sidebarActions.setContextMenu({
                          kind: 'column',
                          x: e.clientX,
                          y: e.clientY,
                          connection,
                          database,
                          databaseKey,
                          table: table.name,
                          column: col.name,
                          schemaName
                        })
                      }}
                    >
                      {col.isPrimaryKey ? (
                        <Key weight="fill" className="tree-icon pk-icon" />
                      ) : (
                        <Columns weight="duotone" className="tree-icon icon-column" />
                      )}
                      <span className="tree-label" title={col.name}>
                        <SearchHighlight text={col.name} />
                      </span>
                      <small className="column-type-badge" title={fieldComments ? col.comment : undefined}>
                        {col.type}
                        {fieldComments && col.comment ? ' · ' + col.comment : ''}
                      </small>
                    </div>
                  ))}
                {tableGroupExpanded &&
                  tableGroup.key !== 'columns' &&
                  tableObjects.map((objectName) => (
                    <div
                      className="tree-row table-object"
                      key={`${tableGroupKey}:${objectName}`}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        sidebarActions.setContextMenu({
                          kind: 'object',
                          x: event.clientX,
                          y: event.clientY,
                          connection,
                          database,
                          databaseKey,
                          schemaName,
                          table,
                          groupKey: tableGroup.key,
                          groupLabel: tableGroup.label,
                          objectName
                        })
                      }}
                    >
                      <span className="object-bullet" />
                      <span className="tree-label" title={objectName}>
                        <SearchHighlight text={objectName} />
                      </span>
                    </div>
                  ))}
              </div>
            )
          })}
        </div>
      </AnimatedCollapse>
    </div>
  )
})
export default TableNode
