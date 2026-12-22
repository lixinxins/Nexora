import React, { useEffect, useState } from 'react'
import { CaretDown, CaretRight, FolderOpen } from '@phosphor-icons/react'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useDatabaseTabsStore } from '../stores/tabs/useDatabaseTabs'
import TableNode from './TableNode'
import { getObjectGroupIcon, getTableIcon } from './SidebarIcons'
import AnimatedCollapse from './sidebar/AnimatedCollapse'
import SearchHighlight from './sidebar/SearchHighlight'
const BATCH_SIZE = 200
const SchemaNode = React.memo(function SchemaNode({ connection, database, databaseKey, schema, treeConfig }) {
  const expandedGroups = useSidebarStore((s) => s.expandedGroups)
  const sidebarActions = useSidebarStore((s) => s.actions)
  const schemaKey = `${databaseKey}:schema:${schema.name}`
  const schemaExpanded = expandedGroups.has(schemaKey)
  const isSchemaSelected = useSidebarStore((s) => s.selectedTable === schemaKey)
  const tables = schema.tables
  const [visibleTableLimit, setVisibleTableLimit] = useState(BATCH_SIZE)
  const tableGroupKey = `${schemaKey}:tables`
  const tableGroupExpanded = expandedGroups.has(tableGroupKey)
  useEffect(() => {
    if (!tableGroupExpanded) {
      setVisibleTableLimit(BATCH_SIZE)
    }
  }, [tableGroupExpanded])
  const toggleSchema = () => {
    sidebarActions.setExpandedGroups((current) => {
      const next = new Set(current)
      next.has(schemaKey) ? next.delete(schemaKey) : next.add(schemaKey)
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
  const openTableGroupContextMenu = (event) => {
    event.preventDefault()
    event.stopPropagation()
    sidebarActions.setContextMenu({
      kind: 'tableGroup',
      x: event.clientX,
      y: event.clientY,
      connection,
      database,
      databaseKey,
      schemaName: schema.name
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
      groupLabel,
      schemaName: schema.name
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
      objectName,
      schemaName: schema.name
    })
  }
  const displayedTables = tables.length > visibleTableLimit ? tables.slice(0, visibleTableLimit) : tables
  const remainingTableCount = Math.max(0, tables.length - displayedTables.length)
  return (
    <div className="schema-node">
      <div className="tree-row-container">
        <button
          type="button"
          className={`tree-row tree-schema${isSchemaSelected ? ' selected' : ''}`}
          aria-expanded={schemaExpanded}
          onKeyDown={(event) => {
            if (event.key === ' ') {
              event.preventDefault()
              sidebarActions.setSelectedTable(schemaKey)
            }
            if (
              (event.key === 'ArrowRight' && !schemaExpanded) ||
              (event.key === 'ArrowLeft' && schemaExpanded)
            ) {
              event.preventDefault()
              toggleSchema()
            }
          }}
          onFocus={() => sidebarActions.setSelectedTable(schemaKey)}
          onClick={(event) => {
            if (event.detail > 1) return
            sidebarActions.setSelectedTable(schemaKey)
            if (!schemaExpanded) toggleSchema()
            useDatabaseTabsStore
              .getState()
              .openDatabaseOverview(connection, database, { schemaName: schema.name })
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            sidebarActions.setSelectedTable(schemaKey)
            sidebarActions.setContextMenu({
              kind: 'schema',
              x: e.clientX,
              y: e.clientY,
              connection,
              database,
              databaseKey,
              schema
            })
          }}
        >
          <span
            className="table-expand-control"
            onClick={(event) => {
              event.stopPropagation()
              if (event.detail < 2) toggleSchema()
            }}
          >
            {schemaExpanded ? <CaretDown /> : <CaretRight />}
          </span>
          <FolderOpen weight="fill" className="schema-icon" />
          <span className="tree-name" title={schema.name}>
            <SearchHighlight text={schema.name} />
          </span>
          <span className="tree-badge" title={`共 ${schema.tables.length} 个对象`}>
            {schema.tables.length}
          </span>
        </button>
      </div>

      <AnimatedCollapse open={schemaExpanded}>
        <div className="schema-objects">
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
              {getTableIcon()}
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
                  schemaName={schema.name}
                />
              ))}
            {tableGroupExpanded && remainingTableCount > 0 && (
              <div className="tree-batch-load-more schema-batch">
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

          {/* Object groups (views, materializedViews, functions, procedures, sequences) */}
          {treeConfig.groups.map((group) => {
            const groupKey = `${schemaKey}:${group.key}`
            const groupExpanded = expandedGroups.has(groupKey)
            const objects = schema[group.key] ?? []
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
                  {getObjectGroupIcon(group.key)}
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
                            schemaName: schema.name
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
        </div>
      </AnimatedCollapse>
    </div>
  )
})
export default SchemaNode
