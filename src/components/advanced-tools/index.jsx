import { lazy, Suspense, useEffect, useCallback, useMemo, useRef, useState } from 'react'
import { Briefcase, Plus, X, House, MagnifyingGlass, SidebarSimple } from '@phosphor-icons/react'
import { backend, isMock } from '@/services/backend'
import { useConnectionStore, useDialogStore, useTabStore } from '../../stores'
import { hasOpenOverlay } from '../../stores/useOverlayStore'
import { isRemote } from '../../utils/workspace-sections'
import { useTabContextMenu } from '../../hooks/useTabContextMenu'
import TabContextMenuModal from '../layout/TabContextMenuModal'
import { toolboxItems, toolName } from './catalog'
import SchemaDiffView from './SchemaDiffView'
import DataDiffView from './DataDiffView'
import DataTransferView from './DataTransferView'
import ErDiagramView from './ErDiagramView'
import RoutineEditorView from './RoutineEditorView'

const mockViews = {
  schema: SchemaDiffView,
  data: DataDiffView,
  transfer: DataTransferView,
  er: ErDiagramView,
  routine: RoutineEditorView
}

function useToolConnections() {
  const connections = useConnectionStore((s) => s.connections)
  const pending = useRef(new Map())
  const [definitions, setDefinitions] = useState({})
  const connectionOptions = useMemo(
    () =>
      connections
        .filter((c) => !isRemote(c))
        .map((c) => ({
          value: String(c.id),
          label: c.name,
          engine: c.engine,
          environment: c.environment,
          queryDriver: c.queryDriver
        })),
    [connections]
  )
  const databasesByConnection = useMemo(
    () => Object.fromEntries(connections.filter((c) => c.open && !isRemote(c)).map((c) => [c.id, c.databases])),
    [connections]
  )
  const tablesByDbKey = useMemo(() => {
    const result = {}
    for (const [id, databases] of Object.entries(databasesByConnection)) {
      for (const db of databases) {
        const key = id + '\0' + db.name
        const entry = definitions[key]
        result[key] = entry && entry.source === db.tables ? entry.tables : db.tables
      }
    }
    return result
  }, [databasesByConnection, definitions])

  // 连接由资源管理器和工具箱共用，切换页面不关闭连接。
  const loadDatabases = useCallback(async (id) => {
    if (pending.current.has(id)) return pending.current.get(id)
    const store = useConnectionStore.getState()
    const conn = store.connections.find((item) => item.id === id)
    if (!conn || isRemote(conn)) throw Error('连接不可用，请重新选择')
    if (conn.open) return conn.databases
    const request = store.actions
      .toggleConnection(conn)
      .then((result) => {
        if (!result.success) throw Error(result.message)
        return useConnectionStore.getState().connections.find((item) => item.id === id)?.databases ?? []
      })
      .finally(() => pending.current.delete(id))
    pending.current.set(id, request)
    return request
  }, [])

  const loadTables = useCallback(
    async (id, name, schemaName) => {
      const databases = await loadDatabases(id)
      if (!databases.some((db) => db.name === name)) throw Error('数据库不可用，请重新选择')
      const detail = await useConnectionStore.getState().actions.loadDatabaseMetadata(id, name)
      if (!detail?.tables) throw Error('加载数据表失败')
      const schema = schemaName && detail.schemas?.find((s) => s.name === schemaName)
      if (schemaName && !schema) throw Error('模式不存在，请重新选择')
      const tables = schema ? schema.tables : detail.tables
      // 新驱动的字段按表读取，避免对大库中的每个键或集合发起一次请求。
      if (!isMock || useConnectionStore.getState().connections.find((c) => c.id === id)?.queryDriver)
        return tables
      if (!tables.some((table) => !table.columns?.length)) return tables
      const enriched = await Promise.all(
        tables.map(async (table) => {
          if (table.columns?.length) return table
          const def = await backend.tables.getDefinition(id, name, table.name, schemaName)
          if (!def?.columns) return table
          return {
            ...table,
            columns: def.columns.map((c) => ({
              name: c.name,
              type: c.type,
              nullable: !c.notNull,
              isPrimaryKey: c.primaryKey,
              comment: c.comment
            })),
            indexes: def.indexes?.map((index) => index.name) ?? table.indexes,
            foreignKeys:
              def.foreignKeys?.map(
                (fk) =>
                  fk.name + ' (' + fk.column + ') -> ' + fk.referencedTable + '(' + fk.referencedColumn + ')'
              ) ?? table.foreignKeys
          }
        })
      )
      setDefinitions((previous) => ({ ...previous, [id + '\0' + name]: { source: tables, tables: enriched } }))
      return enriched
    },
    [loadDatabases]
  )

  return { connectionOptions, databasesByConnection, tablesByDbKey, loadDatabases, loadTables }
}

import TaskCenter from './TaskCenter'
import { useCommands } from '../layout/commands'
import { useConfirmDialog } from '../ConfirmDialog'
import { AppErrorBoundary } from '../AppErrorBoundary'
import { getPreference, shortcutValue } from '../../stores/usePreferences'
import '../../styles/components/workbench.css'
const Compare = lazy(() => import('./Compare'))
const FileTools = lazy(() => import('./FileTools'))
const views = isMock
  ? mockViews
  : {
      tasks: TaskCenter,
      transfer: lazy(() => import('./Transfer')),
      data: Compare,
      schema: Compare,
      er: lazy(() => import('./Diagram')),
      routine: lazy(() => import('./Routine')),
      dictionary: FileTools,
      import: FileTools,
      export: FileTools,
      script: FileTools,
      backup: FileTools,
      restore: FileTools
    }
const groups = [...new Set(toolboxItems.map((t) => t.group))]
function ToolInstance({ session, data, active }) {
  const { mode, id } = session
  const View = views[mode]
  const options = useMemo(
    () =>
      data.connectionOptions.filter((c) => {
        if (isMock) return true
        if (mode === 'routine') return ['MySQL', 'MariaDB', 'PostgreSQL', '人大金仓'].includes(c.engine)
        return !c.queryDriver
      }),
    [data.connectionOptions, mode]
  )
  const onBusyChange = useCallback((busy) => useTabStore.getState().updateTool(id, { busy }), [id])
  if (!View) return null
  return (
    <div className="nx-toolbox-view" data-tool={mode} hidden={!active}>
      <AppErrorBoundary active={active}>
        <Suspense fallback={<p>正在加载{toolName(mode)}…</p>}>
          {mode !== 'tasks' && !options.length && !session.busy ? (
            <div className="wb-empty">
              <Briefcase size={36} />
              <h3>暂无支持此工具的连接</h3>
              <p>
                {mode === 'routine'
                  ? '支持 MySQL、MariaDB、PostgreSQL 和人大金仓'
                  : '请添加支持表结构与事务的数据库连接'}
              </p>
              <button
                className="nx-tool-primary"
                onClick={() => useDialogStore.getState().actions.newConnection('database')}
              >
                新建连接
              </button>
            </div>
          ) : (
            <View
              {...data}
              {...session}
              connectionOptions={options}
              active={active}
              config={session.config || {}}
              initialRoutineSql={session.routineSql}
              initialSource={session.config?.source || session.source}
              onBusyChange={onBusyChange}
            />
          )}
        </Suspense>
      </AppErrorBoundary>
    </div>
  )
}
export default function ToolboxPage({ active }) {
  const id = useTabStore((s) => s.activeTool)
  const sessions = useTabStore((s) => s.toolSessions)
  const open = useTabStore((s) => s.openTool)
  const data = useToolConnections()
  const { confirm, confirmDialog } = useConfirmDialog()
  const [search, setSearch] = useState('')
  const [mini, collapse] = useState(false)
  const current = sessions[id]
  const tabs = Object.values(sessions)
  const menuTabs = tabs.map((tab) => ({
    id: tab.id,
    kind: 'tool',
    label: toolName(tab.mode) + (tab.order > 1 ? ' ' + tab.order : ''),
    pinned: tab.busy,
    dirty: tab.dirty,
    close: () => useTabStore.getState().closeTool(tab.id)
  }))
  const tabMenu = useTabContextMenu(menuTabs)
  const focus = (key) => useTabStore.setState({ activeTool: key })
  const close = async (key) => {
    const item = useTabStore.getState().toolSessions[key]
    if (!item || item.busy) return true
    if (
      item.dirty &&
      !(await confirm({
        title: '关闭工具',
        message: '此工具还有未保存的内容，确认放弃修改？',
        confirmLabel: '放弃修改'
      }))
    )
      return false
    useTabStore.getState().closeTool(key)
    return true
  }
  const next = (step) => {
    if (tabs.length) focus(tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length].id)
  }
  useCommands(active, {
    newTool: () => (current && current.mode !== 'tasks' ? open(current.mode, {}) : open('transfer', {})),
    close: () => close(id),
    next: () => next(1),
    prev: () => next(-1),
    closeAll: async () => {
      for (const tab of tabs) if (!(await close(tab.id))) break
    },
    closeOthers: async () => {
      for (const tab of tabs) if (tab.id !== id && !(await close(tab.id))) break
    },
    sidebar: () => collapse((v) => !v)
  })
  useEffect(() => {
    if (!active) return
    const key = (e) => {
      if (e.defaultPrevented || e.isComposing || hasOpenOverlay()) return
      if (shortcutValue(e) === getPreference('keyClose') && id) {
        e.preventDefault()
        void close(id)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const strip = useRef(null)
  useEffect(() => {
    if (active)
      strip.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, id])
  const matches = toolboxItems.filter((t) =>
    (t.label + t.description).toLowerCase().includes(search.trim().toLowerCase())
  )
  return (
    <section className="nx-toolbox wb-shell" hidden={!active} aria-label="工具箱">
      {confirmDialog}
      {tabMenu.confirmDialog}
      {active && tabMenu.index >= 0 && (
        <TabContextMenuModal
          tabContextMenu={tabMenu.menu}
          contextMenuTabs={menuTabs}
          contextMenuTabIndex={tabMenu.index}
          onRunTabContextAction={tabMenu.run}
        />
      )}
      <aside className={'wb-nav' + (mini ? ' mini' : '')}>
        <header>
          <button title="工具箱首页" onClick={() => focus(null)}>
            <Briefcase />
            <span>工具箱</span>
          </button>
          <button
            title="收起工具目录"
            onClick={() => {
              setSearch('')
              collapse(true)
            }}
          >
            <SidebarSimple />
          </button>
        </header>
        {!mini && (
          <label>
            <MagnifyingGlass />
            <input placeholder="搜索工具" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        )}
        {groups.map((group) => {
          const items = matches.filter((t) => t.group === group)
          return (
            items.length > 0 && (
              <div key={group}>
                <small>{group}</small>
                {items.map(({ mode, icon: Icon, label }) => (
                  <button
                    key={mode}
                    title={label}
                    aria-pressed={current?.mode === mode}
                    onClick={() => open(mode)}
                  >
                    <Icon />
                    <span>{label}</span>
                    {tabs.some((t) => t.mode === mode && t.busy) && <i className="wb-dot" />}
                  </button>
                ))}
              </div>
            )
          )
        })}
        {mini && (
          <button title="展开工具目录" onClick={() => collapse(false)}>
            <SidebarSimple />
          </button>
        )}
      </aside>
      <section className="wb-stage">
        <nav
          ref={strip}
          className="wb-tabs"
          aria-label="已打开的工具"
          onContextMenu={(event) => event.preventDefault()}
        >
          <button title="工具箱首页" aria-pressed={!id} onClick={() => focus(null)}>
            <House />
          </button>
          {tabs.map((t) => (
            <div
              key={t.id}
              className={t.id === id ? 'selected' : ''}
              onContextMenu={(event) => tabMenu.openTabContextMenu(event, t)}
            >
              <button onClick={() => focus(t.id)}>
                {t.busy && <i className="wb-dot" />}
                {toolName(t.mode)}
                {t.order > 1 ? ' ' + t.order : ''}
                {t.dirty ? ' •' : ''}
              </button>
              <button title={t.busy ? '请先停止任务' : '关闭'} disabled={t.busy} onClick={() => close(t.id)}>
                <X />
              </button>
            </div>
          ))}
          <label className="wb-add" title="新建工具标签">
            <Plus />
            <select
              aria-label="新建工具标签"
              value=""
              onChange={(e) => {
                if (e.target.value) open(e.target.value, {})
              }}
            >
              <option disabled value="">
                新建工具标签
              </option>
              {toolboxItems
                .filter((t) => t.mode !== 'tasks')
                .map((t) => (
                  <option key={t.mode} value={t.mode}>
                    {t.label}
                  </option>
                ))}
            </select>
          </label>
        </nav>
        {!current && (
          <div className="nx-toolbox-index">
            <div>
              <h1>工具箱</h1>
              <div className="nx-toolbox-grid">
                {matches.map(({ mode, label, description, icon: Icon }) => (
                  <button key={mode} onClick={() => open(mode, {})}>
                    <span className="nx-welcome-icon">
                      <Icon />
                    </span>
                    <Plus />
                    <strong>{label}</strong>
                    <span>{description}</span>
                  </button>
                ))}
              </div>
              {matches.length === 0 && <p>没有找到匹配的工具</p>}
            </div>
          </div>
        )}
        {tabs.map((t) => (
          <ToolInstance key={t.id} session={t} data={data} active={active && id === t.id} />
        ))}
      </section>
    </section>
  )
}
