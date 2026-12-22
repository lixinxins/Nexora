import {relatedDocuments} from './document-actions'
import {
  ArrowsClockwise,
  ArrowsLeftRight,
  Broom,
  Code,
  Copy,
  FileSql,
  FolderOpen,
  Info,
  PencilSimple,
  Trash,
  Wrench
} from '@phosphor-icons/react'
import { maintenance } from '@/shared/table-maintenance'
import { isMock } from '@/services/backend'
import { getEngineCapabilities, qualifiedName, tableReference } from '@/shared/engine-capabilities'
import { changeSelectedTables } from '../../stores/tabs/changeSelectedTables'
import { affectedTableTabs, syncChangedTables } from '../../stores/tabs/tableChanges'
import {
  action,
  submenu,
  divider,
  dangerous,
  copy,
  query,
  call,
  toolActions,
  transfer,
  exportData,
  importData
} from './actions'

export function getTableCommands(c) {
  const m = c.menu,
    { connection: conn, database: db } = m
  if (m.selected?.length > 1) {
    const count = m.selected.length
    const change = (op) => changeSelectedTables(conn, db, m.selected, op, c, c.sidebarActions.clearTableSelection)
    return [
      action('open', '打开选中的 ' + count + ' 张表', FolderOpen, () =>
        m.selected.forEach((t) => c.openTableData(conn, db, t))
      ),
      action('copy', '复制所选表名', Copy, () => copy(m.selected.map((t) => t.name).join('\n'), c)),
      !isMock && !conn.queryDriver && new Set(m.selected.map(t=>t.schemaName ?? m.schemaName)).size === 1 &&
        action('transfer-selection', '传输选中的 ' + count + ' 张表', ArrowsLeftRight, () =>
          c.openTool('transfer', {
            source: { connectionId: conn.id, databaseName: db.name, schemaName: m.selected[0].schemaName ?? m.schemaName },
            config: { scope: 'multi', selected: m.selected.map(t=>t.name) }
          })
        ),
      !conn.queryDriver && divider('danger'),
      !conn.queryDriver && action('truncate', '清空选中的 ' + count + ' 张表', Broom, () => change('truncate'), dangerous),
      !conn.queryDriver && action('delete', '删除选中的 ' + count + ' 张表', Trash, () => change('delete'), dangerous)
    ]
  }
  const table = { ...m.table, schemaName: m.schemaName ?? m.table.schemaName ?? m.schema?.name }
  const { name, schemaName } = table
  const args = [conn, db, table]
  const ops = c.tableOps
  const target = tableReference(conn.engine, db.name, name, schemaName, conn.username)
  const definition = async () => (await call(m, 'definition', { objectName: name, type: 'table' })).sql
  const showDDL = async () => query(m, c, 'DDL · ' + name, await definition())
  const generate = (kind) => ops.handleGenerateSql(...args, kind, schemaName)
  if (conn.queryDriver) return [
    action('open', '打开数据', FolderOpen, () => c.openTableData(...args)),
    action('query', '新建查询', Code, () => generate('select')),
    relatedDocuments(m),
    action('name', '复制名称', Copy, () => copy(name, c)),
    !['Redis', 'MongoDB'].includes(conn.engine) && exportData({ view: true }),
    action('refresh', '刷新', ArrowsClockwise, () => c.connActions.refreshDatabase(conn.id, db.name))
  ]
  const options = getEngineCapabilities(conn.engine)?.maintenance || []
  return [
    action('open', '打开数据表', FolderOpen, () => c.openTableData(...args)),
    action('design', '设计数据表', PencilSimple, () => c.designTable(...args)),
    action('query', '新建查询', Code, () => generate('select')),
    relatedDocuments(m),
    divider('edit'),
    submenu(
      'clone',
      '复制数据表',
      Copy,
      [false, true].map((data) =>
        action('clone-' + data, data ? '复制结构和数据' : '仅复制结构', Copy, () =>
          ops.handleCopyTable(...args, data)
        )
      )
    ),
    action('rename', '重命名', PencilSimple, () => {
      if (affectedTableTabs(conn.id, db.name, [table]).dirty) throw Error('请先保存或取消当前修改')
      c.dialogActions.openRenameTableDialog(...args)
    }),
    divider('sql'),
    submenu('copy', '复制', Copy, [
      action('name', '表名', Copy, () => copy(name, c)),
      action('qualified', '完整表名', Copy, () =>
        copy(qualifiedName(conn.engine, { database: db.name, schema: schemaName, name }), c)
      ),
      action('fields', '所有字段名', Copy, () => copy(table.columns.map((col) => col.name).join(', '), c)),
      action('ddl', '建表语句', Copy, async () => copy(await definition(), c))
    ]),
    submenu('generate', '生成 SQL', Code, [
      ...['select', 'insert', 'update', 'delete'].map((kind) =>
        action(kind, kind.toUpperCase(), Code, () => generate(kind))
      ),
      action('create', 'CREATE TABLE', FileSql, showDDL),
      action('drop', 'DROP TABLE', FileSql, () => query(m, c, 'DROP · ' + name, 'DROP TABLE ' + target + ';')),
      action('truncate', conn.engine === 'SQLite' ? '清空表（DELETE）' : 'TRUNCATE TABLE', FileSql, () =>
        query(
          m,
          c,
          '清空 · ' + name,
          (conn.engine === 'SQLite' ? 'DELETE FROM ' : 'TRUNCATE TABLE ') + target + ';'
        )
      )
    ]),
    action('ddl', '查看建表语句', FileSql, showDDL),
    divider('data'),
    toolActions(c.menu),
    importData,
    exportData(),
    transfer,
    divider('tools'),
    options.length > 0 &&
      submenu(
        'maintain',
        '表维护',
        Wrench,
        options.map((kind) =>
          action(kind, maintenance[kind].label, Wrench, () =>
            c.openMaintenance({ connection: conn, database: db, table, kind })
          )
        )
      ),
    action('info', '表属性', Info, () => ops.handleShowTableInfo(...args)),
    action('refresh', '刷新', ArrowsClockwise, async () => {
      if (affectedTableTabs(conn.id, db.name, [table]).dirty) throw Error('请先保存或取消当前修改')
      await c.connActions.refreshTable(conn.id, db.name, name, schemaName)
      syncChangedTables(conn.id, db.name, [table], 'refresh')
    }),
    divider('danger'),
    action('truncate', '清空表数据', Broom, () => ops.handleTruncateTable(...args), dangerous),
    action('delete', '删除数据表', Trash, () => ops.handleDeleteTable(...args), dangerous)
  ]
}
