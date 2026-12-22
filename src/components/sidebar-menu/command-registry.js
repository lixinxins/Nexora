// 从各个命令文件导入
import { getQueryGroupCommands, getSavedQueryCommands } from './query-commands'
import { getConnectionCommands } from './connection-commands'
import { getDatabaseCommands } from './database-commands'
import { getSchemaCommands } from './schema-commands'
import { getTableCommands } from './table-commands'
import { getTableGroupCommands, getColumnCommands } from './table-object-commands'
import { getObjectCommands, getObjectGroupCommands } from './generic-object-commands'
import { getConnectionGroupCommands } from './group-commands'
import { getSidebarBlankCommands } from './area-commands'
/**
 * 根据菜单类型获取对应的命令列表
 */
export function getCommandsForKind(kind, ctx) {
  switch (kind) {
    case 'connection':
      return getConnectionCommands(ctx)
    case 'queryGroup':
      return getQueryGroupCommands(ctx)
    case 'savedQuery':
      return getSavedQueryCommands(ctx)
    case 'database':
      return getDatabaseCommands(ctx)
    case 'schema':
      return getSchemaCommands(ctx)
    case 'table':
      return getTableCommands(ctx)
    case 'tableGroup':
      return getTableGroupCommands(ctx)
    case 'column':
      return getColumnCommands(ctx)
    case 'object':
      return getObjectCommands(ctx)
    case 'objectGroup':
      return getObjectGroupCommands(ctx)
    case 'connectionGroup':
      return getConnectionGroupCommands(ctx)
    case 'sidebarBlank':
      return getSidebarBlankCommands(ctx)
    default:
      return []
  }
}
