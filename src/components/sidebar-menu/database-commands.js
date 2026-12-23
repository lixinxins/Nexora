import {relatedDocuments} from './document-actions'
import {
  ArrowsClockwise,
  Code,
  Copy,
  Database,
  FileCode,
  FolderOpen,
  Info,
  PencilSimple,
  Plus,
  Trash
} from '@phosphor-icons/react'
import { getEngineCapabilities } from '@/shared/engine-capabilities'
import { affectedTableTabs, syncChangedTables } from '../../stores/tabs/tableChanges'
import { useDatabaseTabsStore } from '../../stores/tabs/useDatabaseTabs'
import {
  action,
  divider,
  dangerous,
  copy,
  query,
  toolActions,
  transfer,
  runSqlFile,
  exportData,
  importData,
  scopedDatabase
} from './actions'
import { newObject } from './generic-object-commands'

export const createTable = action('new-table', '新建数据表', Plus, (m, c) =>
  c.openTableDesigner(m.connection, scopedDatabase(m), m.schemaName ?? m.schema?.name)
)
export const refresh = action('refresh', '刷新', ArrowsClockwise, (m, c) =>
  c.connActions.refreshDatabase(m.connection.id, m.database.name)
)
export const dictionary = action('dictionary', '生成数据字典', FileCode, (m, c) =>
  c.tableOps.handleExportDataDictionary(m.connection, scopedDatabase(m))
)
export const overview = action('overview', '打开数据库', FolderOpen, (m) =>
  useDatabaseTabsStore.getState().openDatabaseOverview(m.connection, m.database)
)
export function getDatabaseCommands(c) {
  const m = c.menu,
    { connection, database } = m
  if (connection.queryDriver) return [
    overview,
    relatedDocuments(m),
    action('query', '新建查询', Code, () => query(m, c)),
    action('name', '复制数据库名称', Copy, () => copy(database.name, c)),
    action('info', '数据库属性', Info, () => c.dialogActions.setSidebarInfo({ connection, database })),
    refresh
  ]
  const caps = getEngineCapabilities(connection.engine)
  return [
    overview,
    relatedDocuments(m),
    action('query', '新建查询', Code, () => query(m, c)),
    divider('create'),
    createTable,
    ...['views', 'procedures', 'functions'].filter((key) => caps?.objectTypes.includes(key)).map(newObject),
    divider('settings'),
    action('name', '复制数据库名称', Copy, () => copy(database.name, c)),
    caps?.supportsRenameDatabase &&
      action('edit', '编辑数据库', PencilSimple, () =>
        c.dialogActions.setDatabaseDialog({ connection, database })
      ),
    divider('data'),
    toolActions(c.menu),
    importData,
    exportData({ database: true }),
    runSqlFile,
    dictionary,
    transfer,
    divider('info'),
    action('info', '数据库属性', Info, () => c.dialogActions.setSidebarInfo({ connection, database })),
    refresh,
    caps?.supportsDropDatabase && divider('danger'),
    caps?.supportsDropDatabase &&
      action(
        'delete',
        '删除数据库',
        Trash,
        async () => {
          const tables = [
            ...database.tables,
            ...(database.schemas ?? []).flatMap((s) => s.tables.map((t) => ({ ...t, schemaName: s.name })))
          ]
          if (affectedTableTabs(connection.id, database.name, tables).dirty)
            throw Error('请先保存或取消未提交的表修改')
          if (
            !(await c.confirm({
              title: '删除数据库',
              message: '确定删除数据库“' + database.name + '”及其全部数据吗？',
              confirmLabel: '删除数据库'
            }))
          )
            return
          const result = await c.connActions.deleteDatabase(connection, database)
          if (result.success) {
            syncChangedTables(connection.id, database.name, tables, 'delete')
            const tabs = useDatabaseTabsStore.getState()
            for (const tab of tabs.databaseTabs) {
              if (tab.connectionId === connection.id && tab.databaseName === database.name)
                tabs.closeDatabaseOverview(tab.id)
            }
            c.sidebarActions.forgetDatabase(m.databaseKey)
            if (result.refreshFailed) c.showToast('info', '数据库已删除，列表刷新失败，请刷新连接')
            else c.showToast('success', '已删除数据库“' + database.name + '”')
          }
          return result
        },
        dangerous
      )
  ]
}
