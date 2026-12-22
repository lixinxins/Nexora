import { backend } from '@/services/backend'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useGlobalCloseMenu } from '../hooks/useGlobalCloseMenu'
import {
  CaretDown,
  Folder,
  Folders,
  ArrowsClockwise,
  List,
  Plus,
  Rows,
  X,
  SidebarSimple
} from '@phosphor-icons/react'
import { useSavedQueries, queryScope } from '../stores/useSavedQueries'
import { usePreference, setPreference } from '../stores/usePreferences'
import SidebarConnectionRow from './SidebarConnectionRow'
import SidebarContextMenu from './SidebarContextMenu'
import DocumentSidebarSection from './doc/DocumentSidebarSection'
import { connectionSection, isRemote, isStandalone } from '../utils/workspace-sections'
import { useTabStore } from '../stores/useTabStore'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useTerminalTabsStore } from '../stores/tabs/useTerminalTabs'
import { useUIStore } from '../stores/useUIStore'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useToast } from '../contexts/ToastContext'
import { useDialogStore } from '../stores/useDialogStore'
import { useQueryTabsStore } from '../stores/tabs/useQueryTabs'
import SearchHighlight from './sidebar/SearchHighlight'
import SidebarSearch from './sidebar/SidebarSearch'
import AnimatedCollapse from './sidebar/AnimatedCollapse'
import { groupConnections, remoteAddress, remoteConnectionStates, UNGROUPED } from './sidebar/connection-groups'
// ── Engine tree configs ────────────────────────────────────
const relationalTableGroups = [
  { key: 'columns', label: '字段' },
  { key: 'indexes', label: '索引' },
  { key: 'foreignKeys', label: '外键' },
  { key: 'checks', label: '检查约束' },
  { key: 'triggers', label: '触发器' }
]
const engineTreeConfigs = {
  MySQL: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'functions', label: '函数' },
      { key: 'procedures', label: '存储过程' }
    ],
    tableGroups: relationalTableGroups
  },
  MariaDB: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'procedures', label: '存储过程' },
      { key: 'functions', label: '函数' },
      { key: 'events', label: '事件' }
    ],
    tableGroups: relationalTableGroups
  },
  PostgreSQL: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'materializedViews', label: '物化视图' },
      { key: 'foreignTables', label: '外部表' },
      { key: 'procedures', label: '存储过程' },
      { key: 'functions', label: '函数' },
      { key: 'sequences', label: '序列' },
      { key: 'types', label: '自定义类型' },
      { key: 'domains', label: '域' },
      { key: 'extensions', label: '扩展' }
    ],
    tableGroups: [...relationalTableGroups, { key: 'policies', label: '行级安全策略（RLS）' }]
  },
  SQLite: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'indexes', label: '索引' },
      { key: 'triggers', label: '触发器' }
    ],
    tableGroups: relationalTableGroups.filter((g) => g.key !== 'foreignKeys')
  },
  'SQL Server': {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'procedures', label: '存储过程' },
      { key: 'functions', label: '函数' },
      { key: 'synonyms', label: '同义词' }
    ],
    tableGroups: relationalTableGroups
  },
  Oracle: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'materializedViews', label: '物化视图' },
      { key: 'sequences', label: '序列' },
      { key: 'procedures', label: '存储过程' },
      { key: 'functions', label: '函数' },
      { key: 'packages', label: '包' }
    ],
    tableGroups: relationalTableGroups
  },
  TiDB: { itemLabel: '数据表', groups: [{ key: 'views', label: '视图' }], tableGroups: relationalTableGroups },
  ClickHouse: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'dictionaries', label: '字典' },
      { key: 'functions', label: '函数' }
    ],
    tableGroups: relationalTableGroups.filter((g) => ['columns', 'indexes', 'checks'].includes(g.key))
  },
  MongoDB: {
    itemLabel: '集合',
    groups: [{ key: 'views', label: '视图' }],
    tableGroups: [
      { key: 'columns', label: '字段' },
      { key: 'indexes', label: '索引' }
    ]
  },
  Redis: { itemLabel: '键', groups: [], tableGroups: [] },
  DuckDB: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'sequences', label: '序列' }
    ],
    tableGroups: relationalTableGroups.filter((g) => ['columns', 'indexes', 'checks'].includes(g.key))
  },
  Elasticsearch: {
    itemLabel: '索引',
    groups: [
      { key: 'aliases', label: '别名' },
      { key: 'dataStreams', label: '数据流' },
      { key: 'mappings', label: '映射' }
    ],
    tableGroups: [{ key: 'columns', label: '映射字段' }]
  },
  达梦: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'materializedViews', label: '物化视图' },
      { key: 'sequences', label: '序列' },
      { key: 'procedures', label: '存储过程' },
      { key: 'functions', label: '函数' },
      { key: 'packages', label: '包' }
    ],
    tableGroups: relationalTableGroups
  },
  人大金仓: {
    itemLabel: '数据表',
    groups: [
      { key: 'views', label: '视图' },
      { key: 'materializedViews', label: '物化视图' },
      { key: 'functions', label: '函数' },
      { key: 'sequences', label: '序列' }
    ],
    tableGroups: relationalTableGroups
  },
  SSH: { itemLabel: '终端服务', groups: [], tableGroups: [] }
}
// ── Component ──────────────────────────────────────────────
export default function ConnectionSidebar() {
  // ── Stores ───────────────────────────────────────────────
  const section = useTabStore((s) => s.activeSection)
  const documents = section === 'doc'
  const remote = section === 'ssh'
  const connections = useConnectionStore((s) => s.connections)
  const connectionLatencies = useConnectionStore((s) => s.connectionLatencies)
  const connectionsLoading = useConnectionStore((s) => s.connectionsLoading)
  const groupsRefreshRequest = useConnectionStore((s) => s.groupsRefreshRequest)
  const connActions = useConnectionStore((s) => s.actions)
  const openSshTerminal = useTerminalTabsStore((s) => s.openSshTerminal)
  const sidebarCollapsed = useUIStore((s) => s.sidebarCollapsed)
  const uiActions = useUIStore((s) => s.actions)
  // ── Sidebar store ────────────────────────────────────────
  const expandedConnections = useSidebarStore((s) => s.expandedConnections)
  const togglingConnections = useSidebarStore((s) => s.togglingConnections)
  const hasSelectedObject = useSidebarStore((s) => Boolean(s.selectedTable || s.tableSelection))
  const focusedConnectionId = useSidebarStore((s) => s.focusedConnectionId)
  const search = useSidebarStore((s) => s.search)
  const contextMenu = useSidebarStore((s) => s.contextMenu)
  const sidebarActions = useSidebarStore((s) => s.actions)
  const { showToast } = useToast()
  // ── Local state ──────────────────────────────────────────
  const preferredWidth = usePreference('sidebarWidth')
  const [sidebarWidth, setSidebarWidth] = useState(preferredWidth)
  useEffect(() => {
    const resize = () => setSidebarWidth(Math.min(preferredWidth, Math.max(220, window.innerWidth - 616)))
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [preferredWidth])
  const [resizing, setResizing] = useState(false)
  const resizeStart = useRef({ pointerX: 0, width: 282 })
  const connectionClickTimer = useRef(null)
  const pendingConnections = useRef(new Map())
  const [connectionErrors, setConnectionErrors] = useState({})
  const density = usePreference('density')
  const sort = usePreference('sort')
  const setDensity = (next) => setPreference('density', next)
  const setSort = (next) => setPreference('sort', next)
  const [filters, setFilters] = useState({})
  const environmentFilter = filters[section]
  const setEnvironmentFilter = (value) =>
    setFilters((current) => ({
      ...current,
      [section]: typeof value === 'function' ? value(current[section]) : value
    }))
  const dialogActions = useDialogStore((state) => state.actions)
  const addQueryTab = useQueryTabsStore((state) => state.addQueryTab)
  const sshTabs = useTerminalTabsStore((state) => state.sshTerminalTabs)
  const remoteStates = useMemo(() => remoteConnectionStates(sshTabs), [sshTabs])
  const [selectedConnection, setSelectedConnection] = useState(0)
  const [connectionGroups, setConnectionGroups] = useState([])
  const [collapsedConnectionGroups, setCollapsedConnectionGroups] = useState(new Set())
  // 同步当前连接的焦点
  useEffect(() => {
    if (focusedConnectionId) {
      setSelectedConnection(focusedConnectionId)
    }
  }, [focusedConnectionId])
  // ── Group management ─────────────────────────────────────
  const loadConnectionGroups = useCallback(() => {
    void backend.connections
      .listGroups()
      .then(setConnectionGroups)
      .catch((err) => showToast('error', err.message || '加载分组失败'))
  }, [showToast])
  useEffect(() => {
    const warn = () => showToast('error', '分组仅在本次会话生效，请检查本机存储空间')
    window.addEventListener('nexora:group-storage-error', warn)
    return () => window.removeEventListener('nexora:group-storage-error', warn)
  }, [showToast])
  useEffect(loadConnectionGroups, [loadConnectionGroups])
  useEffect(() => {
    if (groupsRefreshRequest > 0) loadConnectionGroups()
  }, [groupsRefreshRequest, loadConnectionGroups])
  const [dragOverGroupId, setDragOverGroupId] = useState(null)
  const [dragOverTargetId, setDragOverTargetId] = useState(null)
  const handleReorderConnections = useCallback(
    async (sourceId, targetId) => {
      const source = connections.find((c) => c.id === sourceId)
      const target = connections.find((c) => c.id === targetId)
      if (!source || !target) return
      if (
        (source.groupId ?? null) !== (target.groupId ?? null) ||
        ['SSH', 'RDP'].includes(source.engine) !== ['SSH', 'RDP'].includes(target.engine)
      ) {
        showToast('info', '只能在同一分组内排序。移动到其他分组请拖到分组名称上。')
        return
      }
      const currentList = [...connections]
      const sourceIndex = currentList.findIndex((c) => c.id === sourceId)
      const targetIndex = currentList.findIndex((c) => c.id === targetId)
      if (sourceIndex === -1 || targetIndex === -1) return
      const [moved] = currentList.splice(sourceIndex, 1)
      currentList.splice(targetIndex, 0, moved)
      const orders = currentList.map((c, idx) => ({ id: c.id, sortOrder: idx + 1 }))
      await connActions.updateSortOrders(orders)
    },
    [connections, connActions, showToast]
  )
  const assignGroup = useCallback(
    async (connectionId, groupId) => {
      const connection = connections.find((c) => c.id === connectionId)
      const group = connectionGroups.find((g) => g.id === groupId)
      if (!connection) return
      const category = connectionSection(connection)
      if (groupId !== null && group?.category !== category) {
        showToast('error', '数据库和远程服务器只能移入对应类型的分组')
        return
      }
      const result = await backend.connections.setGroup(connectionId, groupId)
      if (!result.success) showToast('error', result.message)
      if (result.success) {
        loadConnectionGroups()
        void connActions.loadConnections()
      }
      sidebarActions.setContextMenu(null)
    },
    [loadConnectionGroups, connActions, sidebarActions, connections, connectionGroups, showToast]
  )
  const toggleConnectionGroup = (groupId) =>
    setCollapsedConnectionGroups((c) => {
      const next = new Set(c)
      next.has(groupId) ? next.delete(groupId) : next.add(groupId)
      return next
    })
  const expandConnectionGroup = (groupId) =>
    setCollapsedConnectionGroups((current) => {
      if (!current.has(groupId)) return current
      const next = new Set(current)
      next.delete(groupId)
      return next
    })
  const collapseConnectionGroup = (groupId) =>
    setCollapsedConnectionGroups((current) => (current.has(groupId) ? current : new Set(current).add(groupId)))
  const expandAllGroupsInCategory = (category) => {
    if (category === 'database') {
      const open = connections.filter((conn) => conn.open && !['SSH', 'RDP'].includes(conn.engine))
      sidebarActions.setExpandedConnections(new Set(open.map((conn) => conn.id)))
      sidebarActions.setExpandedDatabases(
        new Set(open.flatMap((conn) => conn.databases.map((db) => conn.id + ':' + db.name)))
      )
    }
    const groupIds = connectionGroups.filter((g) => g.category === category).map((g) => g.id)
    groupIds.push(UNGROUPED + '-' + category)
    setCollapsedConnectionGroups((prev) => {
      const next = new Set(prev)
      groupIds.forEach((id) => next.delete(id))
      return next
    })
  }
  const collapseAllGroupsInCategory = (category) => {
    if (category === 'database') {
      sidebarActions.setExpandedConnections(new Set())
      sidebarActions.setExpandedDatabases(new Set())
      sidebarActions.setExpandedGroups(new Set())
      sidebarActions.setExpandedTables(new Set())
      sidebarActions.clearTableSelection()
    }
    const groupIds = connectionGroups.filter((g) => g.category === category).map((g) => g.id)
    groupIds.push(UNGROUPED + '-' + category)
    setCollapsedConnectionGroups((prev) => {
      const next = new Set(prev)
      groupIds.forEach((id) => next.add(id))
      return next
    })
  }
  const refreshConnectionList = () => {
    loadConnectionGroups()
    void connActions.loadConnections()
  }
  useEffect(
    () => () => {
      if (connectionClickTimer.current !== null) window.clearTimeout(connectionClickTimer.current)
    },
    [section]
  )
  const firstConnection = !remote && connections.find((item) => connectionSection(item) === section)
  useEffect(() => {
    if (!firstConnection || selectedConnection !== 0) return
    setSelectedConnection(firstConnection.id)
  }, [firstConnection, selectedConnection])
  // Serialize connection requests so repeated clicks never reverse an in-flight operation.
  const performConnectionToggle = (connection) => {
    const pending = pendingConnections.current.get(connection.id)
    if (pending) return pending
    const current = useConnectionStore.getState().connections.find((item) => item.id === connection.id)
    if (!current) return Promise.resolve(false)
    setSelectedConnection(current.id)
    setConnectionErrors((errors) => {
      const next = { ...errors }
      delete next[current.id]
      return next
    })
    sidebarActions.setTogglingConnections((items) => new Set(items).add(current.id))
    const request = (async () => {
      try {
        const result = await connActions.toggleConnection(current)
        if (!result.success) {
          const message = result.message || '连接失败'
          setConnectionErrors((errors) => ({ ...errors, [current.id]: message }))
          showToast('error', message)
          return false
        }
        sidebarActions.setExpandedConnections((items) => {
          const next = new Set(items)
          current.open ? next.delete(current.id) : next.add(current.id)
          return next
        })
        return true
      } catch (error) {
        const message = error instanceof Error ? error.message : '连接失败'
        setConnectionErrors((errors) => ({ ...errors, [current.id]: message }))
        showToast('error', message)
        return false
      } finally {
        pendingConnections.current.delete(current.id)
        sidebarActions.setTogglingConnections((items) => {
          const next = new Set(items)
          next.delete(current.id)
          return next
        })
      }
    })()
    pendingConnections.current.set(current.id, request)
    return request
  }
  const openOrToggleConnection = async (connection, forceExpand = false) => {
    setSelectedConnection(connection.id)
    const pending = pendingConnections.current.get(connection.id)
    if (pending && !(await pending)) return false
    const current = useConnectionStore.getState().connections.find((item) => item.id === connection.id)
    if (!current) return false
    if (current.open) {
      sidebarActions.setExpandedConnections((items) => {
        const next = new Set(items)
        if (!forceExpand && next.has(current.id)) next.delete(current.id)
        else next.add(current.id)
        return next
      })
      return true
    }
    return performConnectionToggle(current)
  }
  const toggleConnectionFromMenu = async (connection) => {
    sidebarActions.setContextMenu(null)
    await performConnectionToggle(connection)
  }
  const focusConnection = (connection) => {
    useSidebarStore.setState({ selectedTable: '', tableSelection: null })
    setSelectedConnection(connection.id)
    sidebarActions.setFocusedConnectionId(connection.id)
    uiActions.setFocusedItem({ connectionName: connection.name, engine: connection.engine })
  }
  const cancelConnectionClick = () => {
    if (connectionClickTimer.current !== null) window.clearTimeout(connectionClickTimer.current)
    connectionClickTimer.current = null
  }
  const handleConnectionClick = (connection) => {
    focusConnection(connection)
    cancelConnectionClick()
    if (connection.engine === 'SSH' || connection.engine === 'RDP') {
      openSshTerminal(connection)
      return
    }
    connectionClickTimer.current = window.setTimeout(() => {
      connectionClickTimer.current = null
      if (useTabStore.getState().activeSection !== 'database') return
      void openOrToggleConnection(connection, true)
    }, 220)
  }
  const handleConnectionDoubleClick = async (connection) => {
    cancelConnectionClick()
    focusConnection(connection)
    if (connection.engine === 'SSH' || connection.engine === 'RDP') {
      openSshTerminal(connection)
      return
    }
    if (
      !(await openOrToggleConnection(connection, true)) ||
      useTabStore.getState().activeSection !== 'database'
    )
      return
    const current = useConnectionStore.getState().connections.find((item) => item.id === connection.id)
    if (!current) return
    const databaseName = current.defaultDatabase || ''
    addQueryTab({ connectionId: current.id, connectionName: current.name, databaseName })
  }
  useGlobalCloseMenu(Boolean(contextMenu), () => sidebarActions.setContextMenu(null))
  // ── Derived ──────────────────────────────────────────────
  const normalizedSearch = search.trim().toLowerCase()
  const savedQueries = useSavedQueries((s) => s.items)
  const matchingQueryScopes = useMemo(
    () =>
      new Set(
        normalizedSearch
          ? savedQueries.filter((q) => q.name.toLowerCase().includes(normalizedSearch)).map((q) => q.scope)
          : []
      ),
    [normalizedSearch, savedQueries]
  )
  const searchExpansion = useRef(null)
  useEffect(() => {
    const state = useSidebarStore.getState()
    if (!normalizedSearch || documents) {
      const saved = searchExpansion.current
      if (saved) {
        sidebarActions.setExpandedConnections(saved.connections)
        sidebarActions.setExpandedDatabases(saved.databases)
        sidebarActions.setExpandedGroups(saved.groups)
        setCollapsedConnectionGroups(saved.folders)
        searchExpansion.current = null
      }
      return
    }
    if (!searchExpansion.current)
      searchExpansion.current = {
        connections: new Set(state.expandedConnections),
        databases: new Set(state.expandedDatabases),
        groups: new Set(state.expandedGroups),
        folders: new Set(collapsedConnectionGroups)
      }
    const saved = searchExpansion.current
    const expanded = new Set(saved.connections)
    const databases = new Set(saved.databases)
    const groups = new Set(saved.groups)
    for (const connection of useConnectionStore.getState().connections) {
      if (remote || isRemote(connection)) continue
      for (const database of connection.databases) {
        const key = `${connection.id}:${database.name}`
        if (matchingQueryScopes.has(queryScope(connection, database.name))) {
          expanded.add(connection.id)
          databases.add(key)
          groups.add(key + ':queries')
        }
        const matchingSchemas =
          database.schemas?.filter(
            (schema) =>
              schema.name.toLowerCase().includes(normalizedSearch) ||
              schema.tables.some((table) => table.name.toLowerCase().includes(normalizedSearch))
          ) || []
        const matchingTable = database.tables.some((table) =>
          table.name.toLowerCase().includes(normalizedSearch)
        )
        if (database.name.toLowerCase().includes(normalizedSearch) || matchingTable || matchingSchemas.length)
          expanded.add(connection.id)
        if (matchingTable || matchingSchemas.length) databases.add(key)
        if (matchingTable) groups.add(`${key}:tables`)
        for (const schema of matchingSchemas) {
          groups.add(`${key}:schema:${schema.name}`)
          groups.add(`${key}:schema:${schema.name}:tables`)
        }
      }
    }
    setCollapsedConnectionGroups(new Set())
    sidebarActions.setExpandedConnections(expanded)
    sidebarActions.setExpandedDatabases(databases)
    sidebarActions.setExpandedGroups(groups)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedSearch, sidebarActions, remote, documents, matchingQueryScopes])
  const visibleConnections = useMemo(() => {
    const matching = connections.filter((c) => {
      if (connectionSection(c) !== section) return false
      if (environmentFilter && c.environment !== environmentFilter) return false
      if (!normalizedSearch) return true
      if (c.name.toLowerCase().includes(normalizedSearch)) return true
      if (c.groupName?.toLowerCase().includes(normalizedSearch)) return true
      if (remote) return remoteAddress(c).toLowerCase().includes(normalizedSearch)
      if (c.engine.toLowerCase().includes(normalizedSearch)) return true
      if (c.host?.toLowerCase().includes(normalizedSearch)) return true
      return c.databases.some(
        (db) =>
          matchingQueryScopes.has(queryScope(c, db.name)) ||
          db.name?.toLowerCase().includes(normalizedSearch) ||
          db.schemas?.some((s) => s.name?.toLowerCase().includes(normalizedSearch)) ||
          db.schemas?.some((s) =>
            s.tables.some((table) => table.name.toLowerCase().includes(normalizedSearch))
          ) ||
          db.tables?.some((t) => t.name?.toLowerCase().includes(normalizedSearch))
      )
    })
    return [...matching].sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
      if (sort === 'latency')
        return (connectionLatencies[a.id] ?? Infinity) - (connectionLatencies[b.id] ?? Infinity)
      if (sort === 'status') {
        const online = (item) => (remote ? remoteStates.get(item.id) === 'online' : item.connected)
        return Number(online(b)) - Number(online(a))
      }
      return 0
    })
  }, [
    connections,
    normalizedSearch,
    environmentFilter,
    sort,
    connectionLatencies,
    section,
    matchingQueryScopes,
    remote,
    remoteStates
  ])
  const groups = groupConnections(
    connectionGroups,
    visibleConnections,
    section,
    normalizedSearch || environmentFilter
  )
  const selectedId =
    remote && !connections.some((c) => c.id === selectedConnection && isRemote(c))
      ? groups.find((bucket) => bucket.members.length)?.members[0].id
      : selectedConnection

  function renderConnection(connection) {
    return (
      <SidebarConnectionRow
        key={connection.id}
        connection={connection}
        selected={(remote || !hasSelectedObject) && selectedId === connection.id}
        expanded={!remote && expandedConnections.has(connection.id)}
        isToggling={togglingConnections.has(connection.id)}
        isTargetDragOver={dragOverTargetId === connection.id}
        latency={connectionLatencies[connection.id]}
        error={connectionErrors[connection.id] || connection.error}
        sessionStatus={remote ? remoteStates.get(connection.id) : undefined}
        sort={sort}
        treeConfig={engineTreeConfigs[connection.engine]}
        onFocusConnection={focusConnection}
        onCancelConnectionClick={cancelConnectionClick}
        onConnectionClick={handleConnectionClick}
        onConnectionDoubleClick={handleConnectionDoubleClick}
        onOpenOrToggleConnection={openOrToggleConnection}
        onReorderConnections={handleReorderConnections}
        onSetDragOverTargetId={setDragOverTargetId}
        onSetEnvironmentFilter={setEnvironmentFilter}
      />
    )
  }

  function renderGroup({ group, members }) {
    const gid = group?.id ?? UNGROUPED + '-' + section
    const name = group?.name ?? '未分组'
    const collapsed = collapsedConnectionGroups.has(gid)
    const isDragOver = dragOverGroupId === gid
    const header = (
      <div
        className={`connection-folder-row${isDragOver ? ' drag-over' : ''}`}
        style={
          isDragOver
            ? { background: 'var(--primary-surface)', outline: '2px dashed var(--primary)', outlineOffset: -2 }
            : undefined
        }
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          sidebarActions.setContextMenu({
            ...(group ? { kind: 'connectionGroup', group } : { kind: 'sidebarBlank', category: section }),
            x: event.clientX,
            y: event.clientY
          })
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('application/x-nexora-connection')) return
          event.preventDefault()
          setDragOverGroupId(gid)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDragOverGroupId(null)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragOverGroupId(null)
          const cid = Number(event.dataTransfer.getData('application/x-nexora-connection'))
          if (cid) void assignGroup(cid, group?.id ?? null)
        }}
      >
        <button
          type="button"
          data-sidebar-nav
          aria-expanded={!collapsed}
          onClick={() => toggleConnectionGroup(gid)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') expandConnectionGroup(gid)
            else if (event.key === 'ArrowLeft') collapseConnectionGroup(gid)
            else return
            event.preventDefault()
          }}
        >
          <Folder className="explorer-folder-icon" />
          <span title={name}>
            <SearchHighlight text={name} />
          </span>
          <small title={`共 ${members.length} 个连接`}>{members.length}</small>
          <CaretDown className="explorer-folder-caret" />
        </button>
      </div>
    )
    return (
      <section className="explorer-group" key={gid} aria-label={name}>
        {header}
        <AnimatedCollapse open={!collapsed}>
          <div className="explorer-group-items">
            {members.map(renderConnection)}
            {!members.length && <p className="explorer-group-empty">暂无连接</p>}
          </div>
        </AnimatedCollapse>
      </section>
    )
  }
  const newResource = () => {
    if (documents) dialogActions.setDocumentPicker(true)
    else if (remote) dialogActions.setPalette('remote')
    else dialogActions.newConnection('database')
  }
  const newLabel = documents ? '打开或新建文档' : remote ? '新建远程连接' : '新建数据库连接'
  // ── Resize ───────────────────────────────────────────────
  const clampWidth = (w) => Math.min(520, window.innerWidth - 616, Math.max(220, w))
  const startResize = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    resizeStart.current = { pointerX: e.clientX, width: sidebarWidth }
    setResizing(true)
  }
  const resize = (e) => {
    if (!resizing) return
    setSidebarWidth(clampWidth(resizeStart.current.width + e.clientX - resizeStart.current.pointerX))
  }
  const finishResize = (e) => {
    if (!resizing) return
    e.currentTarget.releasePointerCapture(e.pointerId)
    const w = clampWidth(resizeStart.current.width + e.clientX - resizeStart.current.pointerX)
    setSidebarWidth(w)
    setResizing(false)
    setPreference('sidebarWidth', Math.round(w))
  }
  const resizeWithKeyboard = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const w = clampWidth(sidebarWidth + (e.key === 'ArrowRight' ? 10 : -10))
    setSidebarWidth(w)
    setPreference('sidebarWidth', Math.round(w))
  }
  // 切换到独立页面时保留分组和筛选状态。
  if (isStandalone(section)) return null
  return (
    <aside
      className={`connections-panel${resizing ? ' resizing' : ''}${connectionsLoading ? ' loading' : ''}${sidebarCollapsed ? ' collapsed' : ''}${density === 'compact' ? ' compact' : ''}`}
      style={{ width: sidebarWidth, flexBasis: sidebarWidth }}
      data-section={section}
      data-menu-open={contextMenu ? true : undefined}
      aria-busy={connectionsLoading}
      aria-hidden={sidebarCollapsed}
      inert={sidebarCollapsed}
      onContextMenuCapture={(event) => {
        if (!event.currentTarget.contains(event.target)) return
        cancelConnectionClick()
        const row = event.target.closest('.tree-row,.connection-item,.connection-folder-row')
        if (!row) return
        event.currentTarget.querySelector('[data-context-target]')?.removeAttribute('data-context-target')
        row.setAttribute('data-context-target', '')
        if (row.matches('.tree-row,.connection-item')) sidebarActions.setSelectedTable('')
      }}
      onPointerDownCapture={(event) => {
        if (!event.currentTarget.contains(event.target)) return
        if (!event.target.closest('.table-row')) sidebarActions.clearTableSelection()
        if (event.button === 0)
          event.currentTarget.querySelector('[data-context-target]')?.removeAttribute('data-context-target')
      }}
      onKeyDown={(event) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        const target = event.target
        if (target.closest('input, select, textarea, [contenteditable="true"]')) return
        const rows = [
          ...event.currentTarget.querySelectorAll('[data-sidebar-nav], button.tree-row, .sidebar-document-open')
        ].filter(
          (element) =>
            element.offsetHeight > 0 && !element.closest('[inert]') && !element.hasAttribute('disabled')
        )
        const row = target.closest('[data-sidebar-nav], button.tree-row, .sidebar-document-open')
        if (!row) return
        event.preventDefault()
        const current = rows.indexOf(row)
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? rows.length - 1
              : Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))
        rows[next]?.focus()
        rows[next]?.scrollIntoView({ block: 'nearest' })
      }}
      onContextMenu={(e) => {
        if (documents) return
        if (
          e.currentTarget.contains(e.target) &&
          !e.target.closest(
            'button,input,textarea,select,a,[contenteditable],.tree-row,.connection-folder-row,.sidebar-document-row,.sidebar-selectable-name'
          )
        ) {
          e.preventDefault()
          sidebarActions.setContextMenu({
            kind: 'sidebarBlank',
            category: section,
            x: e.clientX,
            y: e.clientY
          })
        }
      }}
    >
      {!documents && connectionsLoading && <span className="sidebar-loading-bar" aria-hidden="true" />}
      <header className="nx-explorer-head">
        <strong>{documents ? '文档' : remote ? '远程连接' : '数据库连接'}</strong>
        {!documents && (
          <button
            type="button"
            className="nx-manage-groups"
            title="分组管理"
            aria-label="分组管理"
            onClick={() => dialogActions.setShowConnectionGroupDialog(true)}
          >
            <Folders />
            <span>分组管理</span>
          </button>
        )}
        <button type="button" title={newLabel} aria-label={newLabel} onClick={newResource}>
          <Plus weight="bold" />
        </button>
        {!documents && (
          <button
            type="button"
            title="刷新连接列表"
            aria-label="刷新连接列表"
            disabled={connectionsLoading}
            onClick={refreshConnectionList}
          >
            <ArrowsClockwise className={connectionsLoading ? 'database-load-spinner' : ''} />
          </button>
        )}
      </header>
      <SidebarSearch key={`search-${section}`} section={section} />
      {environmentFilter && (
        <button
          className="sidebar-environment-filter"
          type="button"
          onClick={() => setEnvironmentFilter(null)}
          title="清除环境筛选"
        >
          {environmentFilter === 'production'
            ? '生产环境'
            : environmentFilter === 'staging'
              ? '测试环境'
              : '开发环境'}
          <X />
        </button>
      )}
      <div className="connection-list" key={`list-${section}`}>
        {documents ? (
          <DocumentSidebarSection search={normalizedSearch} />
        ) : (
          <div
            className={`connection-list-entries${connectionsLoading && connections.length ? ' refreshing' : ''}`}
          >
            {connectionsLoading && !connections.length ? (
              <div className="connection-skeleton" aria-label="正在加载连接列表">
                {[0, 1, 2, 3].map((i) => (
                  <div className="connection-skeleton-item" key={i} style={{ animationDelay: `${i * 80}ms` }}>
                    <span className="connection-skeleton-caret" />
                    <span className="connection-skeleton-icon" />
                    <span className="connection-skeleton-copy">
                      <i />
                      <i />
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              groups.map(renderGroup)
            )}
            {(normalizedSearch || environmentFilter) && visibleConnections.length === 0 && (
              <div className="sidebar-search-empty" role="status">
                <p>{remote ? '未找到匹配的远程连接' : '未找到匹配的连接或数据库'}</p>
                <button
                  type="button"
                  onClick={() => {
                    sidebarActions.setSearch('')
                    setEnvironmentFilter(null)
                  }}
                >
                  清除筛选
                </button>
              </div>
            )}
            {!connectionsLoading && !normalizedSearch && !environmentFilter && !visibleConnections.length && (
              <div className="sidebar-search-empty">
                <button type="button" onClick={newResource}>
                  {newLabel}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {!documents && (
        <div className="sidebar-footer sidebar-toolbar" role="toolbar" aria-label="列表工具栏">
          <select
            aria-label="列表排序"
            title="列表排序"
            value={sort}
            onChange={(event) => setSort(event.target.value)}
          >
            <option value="manual">手动排序</option>
            <option value="name">按名称</option>
            <option value="latency">按延迟</option>
            <option value="status">按状态</option>
          </select>
          <button
            type="button"
            title={density === 'compact' ? '切换舒适视图' : '切换紧凑视图'}
            aria-label={density === 'compact' ? '切换舒适视图' : '切换紧凑视图'}
            aria-pressed={density === 'compact'}
            onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
          >
            {density === 'compact' ? <Rows /> : <List />}
          </button>
          <button
            type="button"
            title="收起左侧列表"
            aria-label="收起左侧列表"
            onClick={uiActions.toggleSidebarCollapsed}
          >
            <SidebarSimple weight="bold" />
          </button>
        </div>
      )}
      <div
        className="sidebar-resizer"
        role="separator"
        aria-label="调整左侧面板宽度"
        aria-orientation="vertical"
        aria-valuemin={220}
        aria-valuemax={520}
        aria-valuenow={sidebarWidth}
        tabIndex={0}
        onPointerDown={startResize}
        onPointerMove={resize}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onKeyDown={resizeWithKeyboard}
      />
      <SidebarContextMenu
        connectionGroups={connectionGroups}
        onToggleConnectionFromMenu={toggleConnectionFromMenu}
        onAssignGroup={assignGroup}
        collapsedConnectionGroups={collapsedConnectionGroups}
        onExpandConnectionGroup={expandConnectionGroup}
        onCollapseConnectionGroup={collapseConnectionGroup}
        onExpandAllGroups={expandAllGroupsInCategory}
        onCollapseAllGroups={collapseAllGroupsInCategory}
        onRefreshConnections={refreshConnectionList}
      />
    </aside>
  )
}
