import { isMock } from '@/services/backend'
import { ArrowsClockwise, Code, Copy, Eye, PencilSimple, Plus, Power, Trash } from '@phosphor-icons/react'
import { qualifiedName, quoteIdentifier } from '@/shared/engine-capabilities'
import { syncChangedTables } from '../../stores/tabs/tableChanges'
import { action, divider, dangerous, query, copy, call, notify, exportData } from './actions'
const kinds = {
  views: ['视图', 'view'],
  procedures: ['存储过程', 'procedure'],
  functions: ['函数', 'function'],
  indexes: ['索引', 'index'],
  triggers: ['触发器', 'trigger'],
  materializedViews: ['物化视图', 'materialized view']
}
export function newObject(key) {
  const [label, type] = kinds[key] || []
  if (!label) return null
  return action('new-' + key, '新建' + label, Plus, (m, c) => {
    const name = qualifiedName(m.connection.engine, {
      schema: m.schemaName || m.schema?.name,
      name: 'new_' + type.replaceAll(' ', '_')
    })
    const table = quoteIdentifier(m.connection.engine, m.table?.name || 'table_name')
    const body = {
      views: ' AS\nSELECT 1;',
      materializedViews: ' AS\nSELECT 1;',
      indexes: ' ON ' + table + ' (column_name);',
      triggers: ' AFTER INSERT ON ' + table + '\nBEGIN\n  SELECT 1;\nEND;',
      procedures: '()\nBEGIN\n  SELECT 1;\nEND;',
      functions: '() RETURNS INTEGER\nBEGIN\n  RETURN 1;\nEND;'
    }
    query(m, c, '新建' + label, 'CREATE ' + type.toUpperCase() + ' ' + name + body[key])
  })
}
export function getObjectGroupCommands(c) {
  const { groupKey, groupLabel } = c.menu
  return [
    !c.menu.connection.queryDriver && newObject(groupKey),
    action('copy', '复制分类名称', Copy, () => copy(groupLabel, c)),
    action('refresh', '刷新', ArrowsClockwise, (m, c) =>
      c.connActions.refreshDatabase(m.connection.id, m.database.name)
    )
  ]
}
export function getObjectCommands(c) {
  const m = c.menu,
    { groupKey: key, objectName: name, connection: conn, database: db, schemaName } = m
  const [label, type] = kinds[key] || [m.groupLabel]
  const ref = qualifiedName(conn.engine, { schema: schemaName, name })
  const view = ['views', 'materializedViews'].includes(key)
  const routine = key === 'procedures' || key === 'functions'
  const statement =
    key === 'functions'
      ? 'SELECT ' + ref + '();'
      : conn.engine === 'SQL Server'
        ? 'EXEC ' + ref + ';'
        : 'CALL ' + ref + '();'
  const ddl = async () => (await call(m, 'definition', { type })).sql
  const execute = async () => {
    if (isMock) return notify(m,c,'objectAction',{type,op:'execute',label:'执行'+label})
    const {sql} = await call(m,'objectAction',{type,op:'execute'})
    const confirmed = await c.confirm({title:'执行'+label, message:sql, confirmLabel:'执行'})
    if (confirmed) c.addQueryTab({connectionId:conn.id, connectionName:conn.name,
      databaseName:db.name, schemaName, initialSql:sql, autoRun:true, title:'执行 · '+name})
  }
  const edit = async () => {
    if (routine && !conn.queryDriver)
      return c.openTool('routine', {
        objectName:name, objectType:type,
        routineSql: await ddl(),
        source: { connectionId: conn.id, databaseName: db.name, schemaName }
      })
    return query(m, c, '编辑 · ' + name, await ddl())
  }
  return [
    view &&
      action('open', '打开' + label, Eye, () =>
        c.openTableData(conn, db, { name, schemaName, columns: [], isView: true })
      ),
    routine && action('execute', '执行…', Code, execute),
    key === 'indexes' && newObject(key),
    type && action('edit', view ? '设计视图' : '编辑' + label, PencilSimple, edit),
    type &&
      action('ddl', key === 'indexes' ? '查看索引属性' : '查看定义', Eye, async () =>
        query(m, c, 'DDL · ' + name, await ddl())
      ),
    routine && action('call', '生成调用语句', Code, () => query(m, c, '调用 · ' + name, statement)),
    key === 'triggers' &&
      ['PostgreSQL','人大金仓'].includes(conn.engine) &&
      action('toggle', '启用或禁用', Power, async () => {
        if (await c.confirm({title:'更改触发器状态',message:'切换“'+name+'”的启用状态？',confirmLabel:'切换'}))
          await notify(m,c,'objectAction',{type,op:'toggle',label:'切换触发器状态'})
      }),
    divider('copy'),
    action('name', '复制名称', Copy, () => copy(name, c)),
    action('full', '复制完整名称', Copy, () =>
      copy(qualifiedName(conn.engine, { database: db.name, schema: schemaName, name }), c)
    ),
    view && exportData({ view: true }),
    action('refresh', '刷新', ArrowsClockwise, () => c.connActions.refreshDatabase(conn.id, db.name)),
    type && divider('danger'),
    type &&
      action(
        'delete',
        '删除' + label,
        Trash,
        async () => {
          if (
            !(await c.confirm({
              title: '删除' + label,
              message: '确定删除“' + name + '”吗？',
              confirmLabel: '删除'
            }))
          )
            return
          await call(m, 'deleteObject', { type })
          if (view) syncChangedTables(conn.id, db.name, [{ name, schemaName }], 'delete')
          await c.connActions.refreshDatabase(conn.id, db.name)
        },
        {
          ...dangerous,
          reason: !isMock || ['view', 'index', 'trigger'].includes(type) ? null : '模拟库不支持删除此类对象'
        }
      )
  ]
}
