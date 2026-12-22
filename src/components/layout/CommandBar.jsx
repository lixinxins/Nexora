import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { Menu, MenuItem } from '@tauri-apps/api/menu'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { hasOpenOverlay } from '../../stores/useOverlayStore'
import {
  Plus,
  Database,
  FileSql,
  FolderOpen,
  ArrowsClockwise,
  Table,
  MagnifyingGlass,
  Gear,
  FileText,
  FloppyDisk,
  TerminalWindow,
  Desktop,
  Play,
  ListChecks,
  DotsThree,
  SidebarSimple,
  ArrowsOut,
  Briefcase,
  DownloadSimple,
  CaretDown,
  SlidersHorizontal,
  Clock,
  Code,
  Trash,
  ChartLine,
  Eye,
  Check
} from '@phosphor-icons/react'
import {
  useConnectionStore,
  useTabStore,
  useDialogStore,
  useUIStore,
  useDocTabsStore,
  useTableDesignerTabsStore,
  useTableDataTabsStore,
  useDatabaseTabsStore,
  useQueryTabsStore,
  useTerminalTabsStore
} from '../../stores'
import { getPreference, setPreference, usePreference, shortcutLabel } from '../../stores/usePreferences'
import { useSidebarStore } from '../../stores/useSidebarStore'
import { useToast } from '../../contexts/ToastContext'
import { useQuerySave } from '../query/QuerySaveProvider'
import { backend, isMock } from '@/services/backend'
import { toolboxItems } from '../advanced-tools/catalog'
import { openSection, navigation } from './navigation'
import { invokeCommand } from './commands'

const key = 'nexora.commands.v1'
const defaults = { visible: true, hidden: {} }
function initial() {
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    if (saved?.hidden) return saved
  } catch {}
  return defaults
}
async function fullscreen() {
  if (isTauri()) {
    const win = getCurrentWindow()
    return win.setFullscreen(!(await win.isFullscreen()))
  }
  if (document.fullscreenElement) return document.exitFullscreen()
  return document.documentElement.requestFullscreen()
}
export function useMenus(section, onQuery) {
  const [prefs, update] = useState(initial)
  const connectionId = useSidebarStore((s) => s.focusedConnectionId)
  const connections = useConnectionStore((s) => s.connections)
  const active = useTabStore((s) => s.activeWorkspace)
  const tool = useTabStore((s) => s.toolSessions[s.activeTool])
  const data = useTableDataTabsStore((s) => s.tableDataTabs.find((t) => t.id === s.activeTableDataId))
  const design = useTableDesignerTabsStore((s) => s.tableDialogs.find((t) => t.id === s.activeTableDialogId))
  const db = useDatabaseTabsStore((s) => s.databaseTabs.find((t) => t.id === s.activeDatabaseTabId))
  const query = useQueryTabsStore((s) => s.queryTabs.find((t) => t.id === s.activeQueryId)?.context)
  const remote = useTerminalTabsStore((s) => s.sshTerminalTabs.find((t) => t.id === s.activeSshTerminalId))
  const doc = useDocTabsStore((s) => s.docTabs.find((t) => t.id === s.activeDocId))
  const ctx =
    active === 'data'
      ? data
      : active === 'tables'
        ? design
        : active === 'database'
          ? db
          : active === 'queries'
            ? query
            : active === 'terminal'
              ? remote
              : null
  const conn = connections.find((c) => c.id === (ctx?.connectionId ?? ctx?.connection?.id ?? connectionId))
  const name = ctx?.databaseName || ctx?.database?.name
  const database =
    conn?.databases?.find((d) => d.name === name) ?? (ctx?.database?.name === name ? ctx?.database : null)
  const source =
    database && conn
      ? {
          connectionId: conn.id,
          databaseName: name,
          schemaName: ctx?.schemaName || ctx?.table?.schemaName,
          tableName: ctx?.table?.name
        }
      : undefined
  const dialogs = useDialogStore.getState().actions
  const actions = useConnectionStore.getState().actions
  const ui = useUIStore.getState().actions
  const saveQuery = useQuerySave()
  const { showToast } = useToast()
  const status = usePreference('statusBar')
  const scale = usePreference('scale')
  const ssh = active === 'terminal' && conn?.engine === 'SSH'
  const local = conn && !['SSH', 'RDP'].includes(conn.engine)
  const sql = active === 'queries' && !query?.isProcessList
  const sqlEditing = sql && !(conn?.queryDriver && ['MongoDB', 'Redis'].includes(conn.engine))
  const hasChanges = useQueryTabsStore((s) => s.dirtyQueryIds.size > 0)
  const dataDirty = useTableDataTabsStore((s) => s.dirtyDataTabIds.has(s.activeTableDataId))
  const designDirty = useTableDesignerTabsStore((s) => s.dirtyTabs.has(s.activeTableDialogId))
  const canSaveTool =
    section === 'toolbox' &&
    !!tool &&
    tool.mode !== 'tasks' &&
    !isMock &&
    !tool.busy &&
    connections.some((c) =>
      tool.mode === 'routine'
        ? ['MySQL', 'MariaDB', 'PostgreSQL', '人大金仓'].includes(c.engine)
        : !['SSH', 'RDP'].includes(c.engine) && !c.queryDriver
    )
  const markdown = active === 'doc' && !!doc && (!doc.kind || doc.kind === 'markdown')
  const codeDoc=active==='doc' && doc?.kind==='code'
  const canSave =
    sql || markdown || codeDoc || (active === 'data' && dataDirty) || (active === 'tables' && designDirty) || canSaveTool
  const hasTabs = !!active || (section === 'toolbox' && !!tool)
  const groups = {}
  const entries = {}
  function add(group, id, label, icon, run, enabled = true, shortcut = '') {
    const item = {
      id,
      label,
      icon,
      enabled: !!enabled,
      shortcut: shortcut && shortcutLabel(getPreference(shortcut)),
      run
    }
    ;(groups[group] ??= []).push(item)
    entries[id] = item
  }
  function send(k) {
    return () => invokeCommand(k)
  }
  function change(next) {
    update(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      showToast('error', '无法保存工具栏设置')
    }
  }
  add('文件', 'connection', '新建数据库连接', Plus, () => dialogs.newConnection('database'))
  add('文件', 'ssh', '新建 SSH 连接', TerminalWindow, () => dialogs.newConnection('ssh'))
  add('文件', 'rdp', '新建远程桌面', Desktop, () => dialogs.newConnection('rdp'))
  add('文件', 'query', '新建查询', FileSql, onQuery, true, 'keyNew')
  add('文件', 'newDoc', '新建文档', FileText, () =>
    useDocTabsStore
      .getState()
      .openDocTab({ title: '未命名文档', content: '', connectionName: '', databaseName: '' })
  )
  add('文件', 'file', '打开文档', FolderOpen, () => {
    openSection('doc')
    dialogs.setDocumentPicker(true)
  })
  add('文件', 'save', '保存', FloppyDisk, send('save'), canSave, 'keySave')
  add('文件', 'saveAs', '另存为', FloppyDisk, send('saveAs'), markdown || codeDoc || sql)
  add(
    '文件',
    'saveQueries',
    '保存全部查询',
    FloppyDisk,
    async () => {
      for (const id of useQueryTabsStore.getState().dirtyQueryIds) if (!(await saveQuery(id))) break
    },
    hasChanges
  )
  add('文件', 'pdf', '导出 PDF', DownloadSimple, send('pdf'), markdown)
  add('文件', 'configIn', '导入连接配置', FolderOpen, () => dialogs.setShowImportConfigDialog(true))
  add('文件', 'configOut', '导出连接配置', DownloadSimple, () => dialogs.setShowExportConfigDialog(true))
  add('文件', 'close', '关闭当前标签', Trash, send('close'), hasTabs, 'keyClose')
  for (const [id, label] of Object.entries({
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    selectAll: '全选'
  }))
    add('编辑', id, label, FileText, async () => {
      if (
        active === 'tables' &&
        ['undo', 'redo'].includes(id) &&
        !document.activeElement?.matches('input,textarea')
      )
        return invokeCommand(id)
      if (id === 'paste') {
        const text = await navigator.clipboard.readText()
        if (!document.execCommand('insertText', false, text)) throw Error('请使用系统粘贴快捷键')
      } else document.execCommand(id)
    })
  add(
    '编辑',
    'find',
    '查找与替换',
    MagnifyingGlass,
    send('find'),
    sql || (tool?.mode === 'routine' && section === 'toolbox')
  )
  add(
    '编辑',
    'format',
    '格式化 SQL',
    Code,
    send('format'),
    sqlEditing || (tool?.mode === 'routine' && section === 'toolbox')
  )
  add('编辑', 'compress', '压缩 SQL', Code, send('compress'), sqlEditing)
  add('编辑', 'preview', '切换文档预览', Eye, send('preview'), markdown)
  for (const n of navigation) add('视图', 'nav-' + n.key, n.label, n.icon, () => openSection(n.key))
  add(
    '视图',
    'sidebar',
    '切换资源管理器',
    SidebarSimple,
    section === 'toolbox' ? send('sidebar') : ui.toggleSidebarCollapsed,
    !['welcome', 'settings'].includes(section),
    'keySidebar'
  )
  add('视图', 'toolbar', prefs.visible ? '隐藏快捷工具栏' : '显示快捷工具栏', SlidersHorizontal, () =>
    change({ ...prefs, visible: !prefs.visible })
  )
  add('视图', 'status', status ? '隐藏状态栏' : '显示状态栏', Eye, () => setPreference('statusBar', !status))
  add('视图', 'fullscreen', '切换全屏', ArrowsOut, fullscreen)
  add('视图', 'larger', '放大界面', Plus, () => setPreference('scale', scale + 5), scale < 125)
  add('视图', 'smaller', '缩小界面', MagnifyingGlass, () => setPreference('scale', scale - 5), scale > 85)
  add('视图', 'reset', '恢复默认布局', ArrowsClockwise, () => {
    change(defaults)
    setPreference('scale', 100)
    setPreference('statusBar', true)
    ui.setSidebarCollapsed(false)
  })
  add(
    '连接',
    'toggle',
    conn?.open ? '关闭连接' : '打开连接',
    Database,
    () => actions.toggleConnection(conn),
    !!local
  )
  add(
    '连接',
    'test',
    '测试连接',
    Check,
    async () => {
      const res = await backend.connections.testUpdate({ id: conn.id })
      showToast(res.success ? 'success' : 'error', res.message)
    },
    !!conn
  )
  add(
    '连接',
    'edit',
    '编辑连接',
    Gear,
    () => {
      dialogs.setEditingConnection(conn)
      dialogs.setShowConnectionDialog(true)
    },
    !!conn
  )
  add('连接', 'duplicate', '复制连接', Plus, () => actions.duplicateConnection(conn), !!conn)
  add('连接', 'groups', '连接分组管理', FolderOpen, () => dialogs.setShowConnectionGroupDialog(true))
  add('连接', 'properties', '查看连接', Eye, () => dialogs.setSidebarInfo({ connection: conn }), !!conn)
  add(
    '连接',
    'terminal',
    '新建终端',
    TerminalWindow,
    () => useTerminalTabsStore.getState().createSshTerminal(conn),
    conn?.engine === 'SSH'
  )
  add(
    '连接',
    'reconnect',
    '重新连接',
    ArrowsClockwise,
    local
      ? async () => {
          const r = await actions.toggleConnection(conn)
          if (r.success) await actions.toggleConnection({ ...conn, open: false })
        }
      : send('reconnect'),
    ssh || (active==='terminal'&&conn?.engine==='RDP') || !!(local && conn.open)
  )
  add('连接', 'files', '文件管理', FolderOpen, send('files'), ssh)
  add('连接', 'monitor', '服务器监控', ChartLine, send('monitor'), ssh)
  add(
    '数据库',
    'createDb',
    '新建数据库',
    Database,
    () => dialogs.setDatabaseDialog({ connection: conn }),
    !!(local && conn.open && !conn.queryDriver && conn.engine !== 'SQLite')
  )
  add(
    '数据库',
    'createTable',
    '新建表',
    Table,
    () => useTableDesignerTabsStore.getState().openTableDesigner(conn, database, source.schemaName),
    !!database && !!conn?.open && !conn?.queryDriver
  )
  add(
    '数据库',
    'design',
    '设计表',
    Table,
    () => useTableDesignerTabsStore.getState().designTable(conn, database, ctx.table),
    !!database && !!conn?.open && active === 'data' && !conn?.queryDriver && !ctx?.table?.isView
  )
  add('数据库', 'refresh', '刷新', ArrowsClockwise, () =>
    ['data', 'tables'].includes(active)
      ? invokeCommand('refresh')
      : database
        ? actions.refreshDatabase(conn.id, name)
        : actions.loadConnections()
  )
  add('数据库', 'run', '运行当前', Play, send('run'), sql, 'keyRun')
  add('数据库', 'all', '运行全部', Play, send('all'), sql)
  add(
    '数据库',
    'stop',
    '停止执行',
    ListChecks,
    send('stop'),
    (sql && !conn?.queryDriver) || (!!tool?.busy && section === 'toolbox')
  )
  add('数据库', 'plan', '执行计划', Code, send('plan'), sql && !conn?.queryDriver)
  add('数据库', 'history', '执行历史', Clock, send('history'), sql)
  add(
    '数据库',
    'process',
    '会话与进程',
    ChartLine,
    () =>
      useQueryTabsStore.getState().addQueryTab({
        connectionId: conn.id,
        connectionName: conn.name,
        databaseName: name || conn.databases[0]?.name || '',
        title: '活动进程 · ' + conn.name,
        isProcessList: true
      }),
    !!(local && conn.open && !conn.queryDriver && conn.engine !== 'SQLite')
  )
  add(
    '数据库',
    'dbInfo',
    '数据库属性',
    Database,
    () => dialogs.setSidebarInfo({ connection: conn, database }),
    !!database && !!conn
  )
  for (const item of toolboxItems)
    add('工具', item.mode, item.label, item.icon, () => {
      const supportsSource =
        item.mode !== 'routine' || ['MySQL', 'MariaDB', 'PostgreSQL', '人大金仓'].includes(conn?.engine)
      const input =
        source && supportsSource && !conn?.queryDriver && item.mode !== 'tasks' ? { source } : undefined
      useTabStore.getState().openTool(item.mode, input)
    })
  if (section === 'toolbox') {
    const current = toolboxItems.find((t) => t.mode === tool?.mode && t.mode !== 'tasks')
    add('工具', 'newTool', '新建' + (current?.label || '数据传输'), Plus, send('newTool'))
  } else {
    add('工具', 'newTool', '打开工具箱', Briefcase, () => openSection('toolbox'))
  }
  add('窗口', 'prev', '上一个标签页', FileText, send('prev'), hasTabs)
  add('窗口', 'next', '下一个标签页', FileText, send('next'), hasTabs)
  add('窗口', 'pin', '固定 / 取消固定', FileText, send('pin'), !!active)
  add('窗口', 'others', '关闭其他标签', Trash, send('closeOthers'), hasTabs)
  add('窗口', 'closeAll', '关闭全部标签', Trash, send('closeAll'), hasTabs)
  add(
    '帮助',
    'search',
    '搜索或输入命令',
    MagnifyingGlass,
    () => dialogs.setPalette('search'),
    true,
    'keySearch'
  )
  add('帮助', 'settings', '偏好设置', Gear, () => openSection('settings'), true, 'keySettings')
  add('帮助', 'updates', '检查更新', ArrowsClockwise, async () => {
    const r = await backend.preferences.checkUpdate()
    showToast(r.success ? 'info' : 'error', r.message || '请在关于页面配置检查地址')
  })
  add('帮助', 'about', '关于 Nexora', Briefcase, () => dialogs.setShowAboutDialog(true))
  const exec = async (item) => {
    if (!item?.enabled || hasOpenOverlay()) return
    try {
      const res = await item.run()
      if (res?.success === false && !res.canceled) showToast('error', res.message || '操作失败')
    } catch (e) {
      showToast('error', e.message || '操作失败')
    }
  }
  const profile = section === 'database' && sql ? 'sql' : section
  const items = {
    welcome: ['connection', 'query', 'file', 'nav-toolbox', 'tasks'],
    database: [
      'connection',
      'query',
      'createTable',
      'refresh',
      'import',
      'export',
      'transfer',
      'schema',
      'data',
      'er',
      'tasks'
    ],
    sql: ['query', 'createTable', 'saveAs', 'script', 'transfer', 'schema', 'data', 'er', 'tasks'],
    ssh: ['ssh', 'rdp', 'terminal', 'reconnect', 'files', 'monitor'],
    doc: ['newDoc', 'file', 'save', 'saveAs', 'preview', 'pdf'],
    toolbox: ['newTool', 'save', 'stop', 'transfer', 'schema', 'data', 'er', 'routine', 'tasks'],
    settings: []
  }[profile]
    .map((id) => entries[id])
    .filter((item) => item && (!isMock || profile !== 'toolbox' || !['save', 'stop'].includes(item.id)))
  const hidden = Array.isArray(prefs.hidden[profile]) ? prefs.hidden[profile] : []
  function toggle(id) {
    change({
      ...prefs,
      hidden: {
        ...prefs.hidden,
        [profile]: hidden.includes(id) ? hidden.filter((k) => k !== id) : [...hidden, id]
      }
    })
  }
  return { groups, items, hidden, toggle, exec, visible: prefs.visible, entries, profile, conn }
}

const editNames = {
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'SelectAll'
}
function useMacMenu(enabled, menus) {
  const ref = useRef(menus)
  ref.current = menus
  const [fallback, setFallback] = useState(!enabled)
  const native = useRef(new Map())
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let closed = false
    let bar
    async function create() {
      const items = [
        {
          text: 'Nexora',
          items: [
            { text: '关于 Nexora', action: () => ref.current.exec(ref.current.entries.about) },
            { text: '偏好设置…', action: () => ref.current.exec(ref.current.entries.settings) },
            { item: 'Separator' },
            { item: 'Hide' },
            { item: 'HideOthers' },
            { item: 'ShowAll' },
            { item: 'Separator' },
            { text: '退出 Nexora', accelerator: 'CmdOrCtrl+Q', action: () => getCurrentWindow().close() }
          ]
        }
      ]
      for (const [text, group] of Object.entries(ref.current.groups)) {
        const children = []
        for (const item of group) {
          if (editNames[item.id]) children.push({ item: editNames[item.id], text: item.label })
          else {
            const child = await MenuItem.new({
              text: item.label,
              enabled: item.enabled,
              action: () => ref.current.exec(ref.current.entries[item.id])
            })
            if (closed) {
              await child.close()
              return
            }
            native.current.set(item.id, child)
            children.push(child)
          }
        }
        items.push({ text, items: children })
      }
      if (closed) return
      bar = await Menu.new({ items })
      if (!closed) {
        const old = await bar.setAsAppMenu()
        await old?.close()
        if (!closed) {
          setFallback(false)
          setReady(true)
        }
      }
    }
    create().catch(() => {
      if (!closed) setFallback(true)
    })
    return () => {
      closed = true
      for (const child of native.current.values()) void child.close()
      native.current.clear()
      void bar?.close()
    }
  }, [enabled])
  const signature = Object.values(menus.entries)
    .map((v) => v.label + Number(v.enabled))
    .join('|')
  useEffect(() => {
    if (!ready) return
    for (const [key, child] of native.current) {
      const item = ref.current.entries[key]
      if (item)
        void Promise.all([child.setEnabled(item.enabled), child.setText(item.label)]).catch(() =>
          setFallback(true)
        )
    }
  }, [signature, ready])
  return fallback
}

export function CommandBar({ menus, isMacOS }) {
  const fallback = useMacMenu(isMacOS && isTauri(), menus)
  const [menu, setMenu] = useState(null)
  const row = useRef(null)
  const root = useRef(null)
  const [capacity, resize] = useState(8)
  const visible = menus.items.filter((v) => !menus.hidden.includes(v.id))
  const main = visible.slice(0, capacity),
    more = visible.slice(capacity)
  useLayoutEffect(() => {
    if (!row.current) return
    const observer = new ResizeObserver(([e]) =>
      resize(Math.max(2, Math.floor((e.contentRect.width - 130) / 113)))
    )
    observer.observe(row.current)
    return () => observer.disconnect()
  }, [menus.visible, menus.profile, fallback])
  useEffect(() => {
    setMenu(null)
  }, [menus.profile])
  useEffect(() => {
    if (!menu) return
    const close = (e) => {
      if (!root.current?.contains(e.target)) setMenu(null)
    }
    const key = (e) => {
      if (e.key === 'Escape' || e.key === 'Tab') return setMenu(null)
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const items = [...root.current.querySelectorAll('[role=menuitem]:enabled')]
      if (!items.length) return
      e.preventDefault()
      const n = items.indexOf(document.activeElement)
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : e.key === 'ArrowDown'
              ? n + 1
              : n < 0
                ? items.length - 1
                : n - 1
      items[(next + items.length) % items.length].focus()
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', key)
    }
  }, [menu])
  const open = (e, id) => {
    const r = e.currentTarget.getBoundingClientRect()
    setMenu(menu?.id === id ? null : { id, left: Math.min(r.left, window.innerWidth - 256), top: r.bottom + 3 })
  }
  const entries = menu?.id === 'custom' ? menus.items : menu?.id === 'more' ? more : menus.groups[menu?.id]
  return (
    <div className="nx-cmd" ref={root} onMouseDown={(e) => e.preventDefault()}>
      {fallback && (
        <nav className="nx-menubar" aria-label="应用菜单">
          {Object.keys(menus.groups).map((k) => (
            <button
              key={k}
              aria-expanded={menu?.id === k}
              aria-haspopup="menu"
              onMouseEnter={(e) => {
                if (menus.groups[menu?.id] && menu.id !== k) open(e, k)
              }}
              onClick={(e) => open(e, k)}
            >
              {k}
            </button>
          ))}
        </nav>
      )}
      {menus.visible && menus.items.length > 0 && (
        <div
          role="toolbar"
          aria-label="快捷工具栏"
          className="nx-quick"
          ref={row}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ id: 'custom', left: Math.min(e.clientX, innerWidth - 250), top: e.clientY })
          }}
        >
          {main.map(({ id, icon: Icon, label, enabled, shortcut }) => (
            <button
              key={id}
              disabled={!enabled}
              title={label + (shortcut ? ' · ' + shortcut : '')}
              onClick={() => {
                setMenu(null)
                menus.exec(menus.entries[id])
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
          {more.length > 0 && (
            <button title="更多操作" onClick={(e) => open(e, 'more')}>
              <DotsThree />
            </button>
          )}
          <button className="nx-custom" title="自定义工具栏" onClick={(e) => open(e, 'custom')}>
            <SlidersHorizontal />
            <CaretDown />
          </button>
        </div>
      )}
      {entries && (
        <div
          role="menu"
          className="nx-cmd-list"
          style={{ left: menu.left, top: menu.top, maxHeight: 'calc(100vh - ' + (menu.top + 12) + 'px)' }}
        >
          {menu.id === 'custom' && <small>选择要显示的快捷操作</small>}
          {entries.map(({ id, icon: Icon, label, enabled, shortcut }) => (
            <button
              role="menuitem"
              key={id}
              disabled={menu.id !== 'custom' && !enabled}
              onClick={() => {
                if (menu.id === 'custom') return menus.toggle(id)
                setMenu(null)
                menus.exec(menus.entries[id])
              }}
            >
              <Icon />
              {label}
              {menu.id === 'custom' ? !menus.hidden.includes(id) && <Check /> : <kbd>{shortcut}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
