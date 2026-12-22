import {relatedDocuments} from './document-actions'
import {
  ArrowsClockwise,
  Code,
  Copy,
  Database,
  Desktop,
  Eye,
  FileSql,
  FolderOpen,
  PencilSimple,
  Plus,
  Power,
  Rows,
  TerminalWindow,
  Trash,
  Wrench
} from '@phosphor-icons/react'
import { backend, isMock } from '@/services/backend'
import { getEngineCapabilities } from '@/shared/engine-capabilities'
import { useTabStore } from '../../stores/useTabStore'
import { action, submenu, divider, dangerous, notify, query, copy, runSqlFile } from './actions'

function address(connection) {
  const { engine, username, port, defaultDatabase } = connection
  const host = connection.host || ''
  if (['SQLite', 'DuckDB'].includes(engine)) return host
  const scheme =
    { 'SQL Server': 'sqlserver', Elasticsearch: 'http', 达梦: 'dm', 人大金仓: 'kingbase' }[engine] ||
    engine.toLowerCase()
  const server = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
  return (
    scheme +
    '://' +
    (username ? encodeURIComponent(username) + '@' : '') +
    server +
    (port ? ':' + port : '') +
    (defaultDatabase ? '/' + encodeURIComponent(defaultDatabase) : '')
  )
}
export function getConnectionCommands(c) {
  const m = c.menu,
    conn = m.connection
  const { engine, id, open } = conn
  const ssh = engine === 'SSH',
    rdp = engine === 'RDP',
    remote = ssh || rdp
  const caps = getEngineCapabilities(engine)
  const groupItems = [
    { id: null, name: '未分组' },
    ...c.connectionGroups.filter((g) => g.category === (remote ? 'ssh' : 'database'))
  ]
  const groups = submenu('move', '移动到分组', FolderOpen, [
    ...groupItems.map((g) =>
      action('group-' + g.id, ((conn.groupId ?? null) === g.id ? '✓ ' : '') + g.name, null, () =>
        c.onAssignGroup(id, g.id)
      )
    ),
    divider('before-manage-groups'),
    action('manage-groups', '分组管理', FolderOpen, () => c.dialogActions.setShowConnectionGroupDialog(true))
  ])
  const environments = [
    ['production', '生产环境'],
    ['staging', '测试环境'],
    ['development', '开发环境'],
    [null, '无环境标签']
  ]
  const colors = [
    ['#3976de', '蓝色'],
    ['#10b981', '绿色'],
    ['#f59e0b', '橙色'],
    ['#ef4444', '红色'],
    ['#8b5cf6', '紫色'],
    ['', '默认颜色']
  ]
  const env = submenu(
    'env',
    '设置环境标签',
    Wrench,
    environments.map(([value, name]) =>
      action('env-' + value, ((conn.environment ?? null) === value ? '✓ ' : '') + name, null, () =>
        c.connActions.setConnectionEnvironment(conn, value)
      )
    )
  )
  const color = submenu(
    'color',
    '设置连接颜色',
    Wrench,
    colors.map(([value, name]) =>
      action(
        'color-' + value,
        ((conn.color || '') === value ? '✓ ' : '') + name,
        null,
        () => c.connActions.setConnectionColor(conn, value),
        { color: value }
      )
    )
  )
  const test = action('test', '测试连接', Power, async () => {
    const result = await backend.connections.testUpdate({ id })
    c.showToast(result.success ? 'success' : 'error', result.message)
  })
  const edit = action('edit', '编辑连接', PencilSimple, () => {
    c.dialogActions.setEditingConnection(conn)
    c.dialogActions.setShowConnectionDialog(true)
  })
  const duplicate = action('duplicate', '复制连接', Copy, () => c.connActions.duplicateConnection(conn))
  const info = action('info', '连接属性', Eye, () => c.dialogActions.setSidebarInfo({ connection: conn }))
  const sessions = c.sshTerminalTabs.filter((t) => t.connection.id === id)
  const disconnect = async () => {
    if (
      !(await c.confirm({
        title: '断开远程连接',
        message: '确定关闭“' + conn.name + '”的 ' + sessions.length + ' 个会话吗？',
        confirmLabel: '断开连接'
      }))
    )
      return
    for (const tab of sessions) {
      const tabs = useTabStore.getState()
      if (tabs.pinnedTabIds.has(tab.id)) tabs.togglePinTab(tab.id)
      c.closeSshTerminal(tab.id)
    }
  }
  const remove = action(
    'delete',
    '删除连接',
    Trash,
    async () => {
      if (
        !(await c.confirm({
          title: '删除连接',
          message: '确定删除连接“' + conn.name + '”吗？',
          detail: isMock ? '将移除此连接配置并释放该连接的模拟数据。' : '将移除此连接配置。',
          confirmLabel: '删除连接'
        }))
      )
        return
      return c.connActions.deleteConnection(conn)
    },
    { ...dangerous, reason: sessions.length ? '请先关闭远程会话' : undefined }
  )
  if (remote)
    return [
      action('open', ssh ? '打开终端' : '打开远程桌面', ssh ? TerminalWindow : Desktop, () =>
        c.openSshTerminal(conn, 'open')
      ),
      ssh && action('new', '新建会话', Plus, () => c.createSshTerminal(conn)),
      ssh && action('files', '打开 SFTP 文件管理', FolderOpen, () => c.openSshTerminal(conn, 'files')),
      rdp &&
        action('fullscreen', '全屏连接', Desktop, () => c.openSshTerminal(conn, 'fullscreen'), {
          reason: null
        }),
      rdp &&
        sessions.length > 0 &&
        action('reconnect', '重新连接', ArrowsClockwise, () => c.openSshTerminal(conn, 'reconnect')),
      relatedDocuments(c.menu),
      divider('address'),
      action('name', '复制名称', Copy, () => copy(conn.name, c)),
      action('ip', '复制 IP 地址', Copy, () => copy(conn.host, c)),
      ssh &&
        action('command', '复制 SSH 命令', TerminalWindow, () =>
          copy(
            'ssh ' +
              (conn.port ? '-p ' + Number(conn.port) + ' ' : '') +
              '-- ' +
              shellQuote((conn.username ? conn.username + '@' : '') + conn.host),
            c
          )
        ),
      divider('settings'),
      edit,
      duplicate,
      groups,
      env,
      color,
      divider('tools'),
      ssh && action('server', '服务器信息', Rows, () => c.openSshTerminal(conn, 'info')),
      test,
      info,
      divider('danger'),
      sessions.length > 0 && action('close', ssh ? '关闭所有会话' : '断开连接', Power, disconnect),
      remove
    ]
  return [
    action('toggle', open ? '关闭连接' : '打开连接', Power, () => c.onToggleConnectionFromMenu(conn)),
    open &&
      action('reconnect', '重新连接', ArrowsClockwise, async () => {
        await notify(m, c, 'reconnect')
        await c.connActions.refreshConnection(id)
      }),
    test,
    open && divider('new'),
    open && action('query', '新建查询', Code, () => query(m, c)),
    open &&
      !conn.queryDriver && engine !== 'SQLite' &&
      action('create', '新建数据库', Database, () => c.dialogActions.setDatabaseDialog({ connection: conn })),
    open && !conn.queryDriver && runSqlFile,
    divider('settings'),
    edit,
    duplicate,
    submenu('copy', '复制连接信息', Copy, [
      action('name', '连接名称', Copy, () => copy(conn.name, c)),
      action('host', '主机地址', Copy, () => copy(conn.host, c)),
      conn.username && action('user', '用户名', Copy, () => copy(conn.username, c)),
      action('url', '连接串（不含密码）', FileSql, () => copy(address(conn), c))
    ]),
    groups,
    env,
    color,
    divider('tools'),
    open &&
      !conn.queryDriver && caps?.supportsProcessList &&
      action('process', '会话与进程管理', Rows, () =>
        c.addQueryTab({
          connectionId: id,
          connectionName: conn.name,
          databaseName: conn.databases[0]?.name || '',
          title: '活动进程 · ' + conn.name,
          isProcessList: true
        })
      ),
    info,
    action('refresh', '刷新', ArrowsClockwise, () => c.connActions.refreshConnection(id)),
    divider('danger'),
    remove
  ]
}
function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}
