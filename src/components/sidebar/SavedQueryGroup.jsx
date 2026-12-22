import { CaretDown, CaretRight, FileSql, Folder, Plus } from '@phosphor-icons/react'
import { useSavedQueries, queryScope } from '../../stores/useSavedQueries'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useTabStore } from '../../stores/useTabStore'
import { useSidebarStore } from '../../stores/useSidebarStore'
import SearchHighlight from './SearchHighlight'

export default function SavedQueryGroup({ connection, database, expanded, onToggle }) {
  const items = useSavedQueries((s) => s.items)
  const error = useSavedQueries((s) => s.error)
  const scope = queryScope(connection, database.name)
  const queries = items.filter((q) => q.scope === scope)
  const term = useSidebarStore((s) => s.search.trim().toLowerCase())
  const matches = term ? queries.filter((query) => query.name.toLowerCase().includes(term)) : queries
  const visible = matches.length ? matches : queries
  const active = useTabStore((s) => s.activeWorkspace === 'queries')
  const selected = useQueryTabsStore(
    (s) => s.queryTabs.find((t) => t.id === s.activeQueryId)?.context.savedQueryId
  )
  const open = useQueryTabsStore((s) => s.openSavedQuery)
  const add = useQueryTabsStore((s) => s.addQueryTab)
  function focusDatabase() {
    useSidebarStore.getState().actions.setFocusedConnectionId(connection.id)
    useSidebarStore.getState().actions.clearTableSelection()
  }
  function menuProps(query) {
    function showMenu(event, keyboard = false) {
      event.preventDefault()
      event.stopPropagation()
      focusDatabase()
      const row = event.currentTarget
      const rect = row.getBoundingClientRect()
      const fromKeyboard = keyboard || (!event.clientX && !event.clientY)
      const sidebar = row.closest('.connections-panel')
      row.focus({ preventScroll: true })
      useSidebarStore.getState().actions.setContextMenu({
        kind: query ? 'savedQuery' : 'queryGroup',
        connection,
        database,
        query,
        expanded,
        x: fromKeyboard ? rect.left + 32 : event.clientX,
        y: fromKeyboard ? rect.bottom : event.clientY,
        toggle: onToggle,
        find: () => {
          const search = sidebar?.querySelector('.connection-search input')
          search?.focus()
          search?.select()
        }
      })
    }
    return {
      'aria-haspopup': 'menu',
      onContextMenu: (event) => showMenu(event),
      onKeyDown: (event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showMenu(event, true)
      }
    }
  }
  return (
    <div className="object-group">
      <button
        type="button"
        className="tree-row tree-section"
        {...menuProps()}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded ? <CaretDown /> : <CaretRight />}
        <Folder />
        <span className="tree-label">查询</span>
        <span>{visible.length}</span>
      </button>
      {expanded && (
        <>
          {visible.map((query) => (
            <button
              key={query.id}
              {...menuProps(query)}
              type="button"
              className="tree-row tree-leaf nx-saved-query"
              aria-current={active && selected === query.id ? 'page' : undefined}
              onClick={(event) => {
                if (event.detail > 1) return
                focusDatabase()
                open(connection, database, query)
              }}
            >
              <FileSql className="tree-icon" />
              <span className="tree-label sidebar-selectable-name" title={query.name} translate="no">
                <SearchHighlight text={query.name} />
              </span>
            </button>
          ))}
          {error && (
            <div className="tree-row tree-leaf" role="alert" title={error}>
              {error}
            </div>
          )}
          <button
            type="button"
            className="tree-row tree-leaf nx-new-query"
            {...menuProps()}
            onClick={(event) => {
              if (event.detail > 1) return
              focusDatabase()
              add({ connectionId: connection.id, connectionName: connection.name, databaseName: database.name })
            }}
          >
            <Plus className="tree-icon" />
            <span className="tree-label">新建查询</span>
          </button>
        </>
      )}
    </div>
  )
}
