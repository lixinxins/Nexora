import {
  ArrowsClockwise,
  CaretDown,
  CaretRight,
  Code,
  Copy,
  Eye,
  MagnifyingGlass,
  PencilSimple,
  FolderOpen
} from '@phosphor-icons/react'
import { quoteIdentifier, tableReference } from '@/shared/engine-capabilities'
import { useDatabaseTabsStore } from '../../stores/tabs/useDatabaseTabs'
import { createTable, dictionary, refresh } from './database-commands'
import { action, divider, query, copy, importData, exportData, scopedDatabase } from './actions'
import { insertInQuery } from '../../utils/query-insertion'

export function getTableGroupCommands(c) {
  const m = c.menu
  const db = scopedDatabase(m)
  const open = (search = false) =>
    useDatabaseTabsStore
      .getState()
      .openDatabaseOverview(m.connection, m.database, { search, schemaName: m.schemaName })
  const expand = (expanded) => {
    const key = m.databaseKey + (m.schemaName ? ':schema:' + m.schemaName : '')
    c.sidebarActions.setExpandedGroups((current) => new Set(current).add(key + ':tables'))
    c.sidebarActions.setExpandedTables((current) => {
      const next = new Set(current)
      for (const t of db.tables) {
        const id = key + ':table:' + t.name
        if (expanded) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }
  return [
    !m.connection.queryDriver && createTable,
    action('open', '打开表管理', FolderOpen, () => open()),
    divider('data'),
    action('search', '搜索数据表', MagnifyingGlass, () => open(true)),
    !m.connection.queryDriver && importData,
    !m.connection.queryDriver && exportData({ picker: true }),
    !m.connection.queryDriver && dictionary,
    divider('tree'),
    action('expand', '全部展开', CaretDown, () => expand(true)),
    action('collapse', '全部折叠', CaretRight, () => expand(false)),
    refresh
  ]
}

export function getColumnCommands(c) {
  const m = c.menu
  const { connection, database, column, schemaName } = m
  const table = scopedDatabase(m).tables.find((t) => t.name === m.table)
  const field = table?.columns?.find((col) => col.name === column)
  const quoted = quoteIdentifier(connection.engine, column)
  const target = tableReference(connection.engine, database.name, m.table, schemaName, connection.username)
  const definition = [
    quoted,
    field?.type,
    field?.nullable === false ? 'NOT NULL' : '',
    field?.isPrimaryKey ? 'PRIMARY KEY' : ''
  ]
    .filter(Boolean)
    .join(' ')
  const append = (clause) => {
    const fragment = clause === 'WHERE' ? quoted + ' = ?' : quoted
    if (insertInQuery(connection.id, database.name, clause, fragment)) return
    const sql =
      clause === 'SELECT'
        ? 'SELECT ' + quoted + ' FROM ' + target
        : 'SELECT * FROM ' + target + '\n' + clause + ' ' + fragment
    query(m, c, '查询 · ' + m.table, sql + ';')
  }
  return [
    action('name', '复制字段名', Copy, () => copy(column, c)),
    action('definition', '复制字段定义', Copy, () => copy(definition, c)),
    action('full', '复制完整字段名', Copy, () => copy(target + '.' + quoted, c)),
    divider('insert'),
    ...['SELECT', 'WHERE', 'ORDER BY', 'GROUP BY'].map((clause) =>
      action(clause, '添加到 ' + clause, Code, () => append(clause))
    ),
    divider('structure'),
    !connection.queryDriver && action(
      'design',
      '设计字段',
      PencilSimple,
      () => c.designTable(connection, database, { ...table, schemaName }, column),
      { reason: table ? null : '请先刷新表结构' }
    ),
    action('info', '查看字段属性', Eye, () =>
      c.confirm({
        title: '字段属性 · ' + column,
        message: definition,
        detail: [target, field?.comment].filter(Boolean).join(' · '),
        confirmLabel: '知道了',
        informational: true
      })
    )
  ]
}
