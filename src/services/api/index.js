import { tools } from './tools.js'
import { action, request } from './client.js'
import { connections } from './connections.js'
import { databases, sidebar } from './databases.js'
import { tables } from './tables.js'
import { designer } from './designer.js'
import { transfer } from './transfer.js'
import { queries } from './queries.js'
import { savedQueries } from './saved-queries.js'
import { ssh } from './ssh.js'
import { rdp } from './rdp.js'
import { documents, markdown, exportWriter, openPath, saveTextFile, showItemInFolder } from './documents.js'
import { getAppInfo } from '../workspace.js'

export const realBackend = {
  getAppInfo,
  tools,
  workspace: { getStats: (range) => request('workspace_get_stats', { range }) },
  preferences: { checkUpdate: () => action('preferences_check_update') },
  connections,
  databases,
  sidebar,
  designer,
  transfer,
  // 兼容现有 backend.tables.* 调用，设计表和数据传输独立维护。
  tables: { ...tables, ...designer, ...transfer },
  queries,
  savedQueries,
  ssh,
  rdp,
  documents,
  markdown,
  exportWriter,
  saveTextFile,
  openPath,
  showItemInFolder
}
