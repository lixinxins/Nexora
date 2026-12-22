import { getPreference } from '../../stores/usePreferences'
import { savedQueries } from './saved-queries.js'
import { querySession } from './query-session.js'
import { methods } from './client.js'
import { ssh, rdp } from './remote.js'
import { getAppInfo } from '../workspace.js'

const unsupported = async () => ({ success: false, message: '模拟模式暂不支持此操作' })
const queryMethods = methods('queries', ['execute', 'updateRow', 'clearHistory'])
const noEvents = () => () => {}
const designer = methods('tables', ['getDefinition', 'getDesign', 'planDesign', 'applyDesign'])
const transfer = {
  ...methods('tables', ['transferDataPage']),
  executeImport: unsupported,
  previewImport: unsupported,
  exportCustomData: unsupported
}
export const mockBackend = {
  savedQueries,
  preferences: {
    async checkUpdate() {
      return { simulated: true, message: '模拟更新检查，未连接发布服务' }
    }
  },
  getAppInfo,

  async saveTextFile({ content, defaultFileName }) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
    link.download = defaultFileName
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    return { success: true, message: '已请求下载', filePath: defaultFileName }
  },
  sidebar: methods('sidebar', [
    'reconnect',
    'deleteObject',
    'definition',
    'exportData',
    'importData',
    'runSqlFile',
    'maintain',
    'objectAction'
  ]),
  workspace: methods('workspace', [], ['getStats']),
  connections: {
    ...methods(
      'connections',
      [
        'importConfig',
        'create',
        'update',
        'test',
        'testUpdate',
        'duplicate',
        'delete',
        'open',
        'close',
        'setGroup',
        'updateGroupMembers',
        'createGroup',
        'deleteGroup',
        'renameGroup',
        'updateSortOrders',
        'updateColor',
        'updateEnvironment',
        'getProcessList'
      ],
      ['list', 'getOne', 'listGroups', 'readDatabaseDetail']
    ),
    selectSqliteFile: async () => ':memory:',
    selectSecurityFile: async () => null,
    executeSqlFile: unsupported,
    previewSqlFile: unsupported,
    killProcess: unsupported,
    exportConfig: unsupported
  },
  databases: {
    ...methods('databases', ['create', 'update', 'delete', 'listCharsets', 'previewExportSql']),
    exportSql: unsupported,
    onExportSqlProgress: noEvents
  },
  designer,
  transfer,
  tables: {
    ...methods('tables', [
      'browse',
      'countPage',
      'readCells',
      'rebasePage',
      'releasePage',
      'changePage',
      'readData',
      'changeTables',
      'updateRows',
      'create',
      'delete',
      'truncate',
      'copy',
      'rename',
      'updateRow',
      'deleteRow'
    ]),
    ...designer,
    ...transfer
  },
  queries: {
    ...queryMethods,
    execute(id, database, sql, _sessionId, limit = 5000) {
      return queryMethods.execute(id, database, sql, limit, getPreference('historyDays'))
    },
    ...querySession
  },
  ssh,
  rdp
}
