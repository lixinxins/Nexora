import { Code, Copy, Info, Plus } from '@phosphor-icons/react'
import { getEngineCapabilities, qualifiedName } from '@/shared/engine-capabilities'
import { toolActions, action, divider, submenu, copy, query } from './actions'
import { createTable, refresh } from './database-commands'
import { newObject } from './generic-object-commands'
export function getSchemaCommands(c) {
  const m = c.menu,
    { connection, database, schema } = m
  const types = getEngineCapabilities(connection.engine)?.objectTypes || []
  return [
    !connection.queryDriver && submenu('create', '新建对象', Plus, [createTable, ...types.filter((key) => key !== 'tables').map(newObject)]),
    action('query', '新建查询', Code, () => query(m, c, '查询 · ' + schema.name)),
    !connection.queryDriver && toolActions(m),
    divider('copy'),
    action('copy', '复制名称', Copy, () => copy(schema.name, c)),
    action('full', '复制完整名称', Copy, () =>
      copy(qualifiedName(connection.engine, { database: database.name, name: schema.name }), c)
    ),
    divider('more'),
    action('info', '属性', Info, () =>
      c.confirm({
        title: 'Schema 属性',
        message: database.name + ' / ' + schema.name,
        detail: '共 ' + schema.tables.length + ' 张表',
        informational: true,
        confirmLabel: '知道了'
      })
    ),
    refresh
  ]
}
