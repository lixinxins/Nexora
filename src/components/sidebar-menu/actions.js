import { backend, isMock } from '@/services/backend'
import { toolboxItems } from '../advanced-tools/catalog'
import { Briefcase, DownloadSimple, FileSql, UploadSimple, ArrowsLeftRight, Plus } from '@phosphor-icons/react'

export const action = (id, label, icon, execute, options = {}) => ({ id, label, icon, execute, ...options })
export const submenu = (id, label, icon, items) => {
  const entries = items.filter(Boolean)
  return entries.length ? { id, label, icon, children: () => entries } : null
}
export const divider = (id) => ({ id, label: '__separator__' })
export const dangerous = { danger: true }
export const createConnection = (category, label, groupId = null) =>
  action('new-' + category, label, Plus, (_, c) => c.dialogActions.newConnection(category, groupId))

export function query(menu, c, title, initialSql = '') {
  const { connection, database } = menu
  return c.addQueryTab({
    connectionId: connection.id,
    connectionName: connection.name,
    databaseName: database?.name ?? (connection.defaultDatabase || connection.databases[0]?.name || ''),
    schemaName: menu.schemaName ?? menu.schema?.name,
    title,
    initialSql,
    autoRun: false
  })
}
export async function copy(text, c) {
  if (!text) throw Error('没有可复制的内容')
  await navigator.clipboard.writeText(text)
  c.showToast('success', '已复制到剪贴板')
}
export async function call(menu, method, extra = {}) {
  const result = await backend.sidebar[method]({
    connectionId: menu.connection?.id,
    databaseName: menu.database?.name,
    schemaName: menu.schemaName ?? menu.schema?.name,
    tableName: typeof menu.table === 'string' ? menu.table : menu.table?.name,
    objectName: menu.objectName,
    ...extra
  })
  if (!result.success && !result.canceled) throw Error(result.message)
  return result
}
export async function notify(menu, c, method, extra) {
  const result = await call(menu, method, extra)
  c.showToast(result.simulated ? 'info' : 'success', result.message)
}
export const runSqlFile = action(
  'run-file',
  isMock ? '运行 SQL 文件（模拟）' : '运行 SQL 文件',
  FileSql,
  (m, c) =>
    isMock
      ? notify(m, c, 'runSqlFile')
      : m.database
        ? c.connActions.runDatabaseSqlFile(m.connection, m.database)
        : c.connActions.runSqlFile(m.connection)
)
export function toolActions(m) {
  const modes = m.table ? ['schema','data','er','dictionary'] : [...(m.schema?['transfer']:[]),'schema','data','er','dictionary','script','backup','restore']
  return submenu('tools', '工具箱', Briefcase, toolboxItems.filter(t=>modes.includes(t.mode)).map(t=>
    action('tool-'+t.mode, t.label, t.icon, (_, c)=>c.openTool(t.mode, {source:{
      connectionId:m.connection.id, databaseName:m.database.name,
      tableName:m.table?.name, schemaName:m.schemaName ?? m.schema?.name ?? m.table?.schemaName
    }}))
  ))
}
export const transfer = action('transfer', '数据传输…', ArrowsLeftRight, (m, c) =>
  c.openTool('transfer', {
    source: {
      connectionId: m.connection.id,
      databaseName: m.database.name,
      tableName: typeof m.table === 'string' ? m.table : m.table?.name,
      schemaName: m.schemaName ?? m.schema?.name ?? m.table?.schemaName
    }
  })
)
export const importData = action('import', isMock ? '导入数据（模拟）' : '导入数据', UploadSimple, (m, c) =>
  m.table
    ? isMock
      ? notify(m, c, 'importData')
      : c.tableOps.handleImportTable(m.connection, scopedDatabase(m), m.table)
    : c.dialogActions.openTablePicker(m.connection, scopedDatabase(m), 'import', isMock)
)
export function scopedDatabase(menu) {
  const schema = menu.schema || menu.database.schemas?.find((item) => item.name === menu.schemaName)
  return schema
    ? { ...menu.database, tables: schema.tables.map((t) => ({ ...t, schemaName: schema.name })) }
    : menu.database
}
export async function download(menu, c, format) {
  const result = await call(menu, 'exportData', { format, tableName: menu.table?.name ?? menu.objectName })
  if (result.canceled) return
  if (result.filePath) { c.showToast('success', result.message); return }
  if (result.simulated) {
    c.showToast('info', result.message)
    return
  }
  const name = menu.table?.name || menu.objectName || menu.database.name
  const saved = await backend.saveTextFile({
    defaultFileName: name + '.' + result.extension,
    kind: result.extension,
    content: result.content
  })
  if (!saved.success && !saved.canceled) throw Error(saved.message)
  if (saved.success) c.showToast('success', isMock ? '已请求下载模拟库数据' : '数据已导出')
}
export function exportData({ database = false, view = false, picker = false } = {}) {
  const formats = [
    ...(!view
      ? [
          ['schema', 'SQL（仅结构）'],
          ['full', 'SQL（结构和数据）'],
          ['data', 'SQL（仅数据）']
        ]
      : []),
    ...(!database
      ? [
          ['excel', isMock ? 'Excel（模拟）' : 'Excel'],
          ['csv', 'CSV'],
          ['json', 'JSON'],
          ['markdown', 'Markdown']
        ]
      : [])
  ]
  return submenu(
    'export',
    '导出数据',
    DownloadSimple,
    formats.map(([key, label]) =>
      action(key, label, DownloadSimple, (m, c) =>
        picker
          ? c.dialogActions.openTablePicker(m.connection, scopedDatabase(m), 'export', key)
          : download(m, c, key)
      )
    )
  )
}
