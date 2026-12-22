import initSqlJs from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { createDatabaseApi } from './database.js'

const ready = initSqlJs({ locateFile: () => wasmUrl }).then(createDatabaseApi)
const groupWrites = new Set([
  'importConfig',
  'create',
  'update',
  'duplicate',
  'delete',
  'setGroup',
  'updateGroupMembers',
  'createGroup',
  'deleteGroup',
  'renameGroup'
])
self.onmessage = async ({ data: { id, group, method, args, initialGroups } }) => {
  try {
    const api = await ready
    if (initialGroups) {
      api.restoreGroups(initialGroups)
      return
    }
    const result = api[group][method](...args)
    const groupState = group === 'connections' && groupWrites.has(method) ? api.snapshotGroups() : undefined
    self.postMessage({ id, result, groupState })
  } catch (e) {
    self.postMessage({ id, error: e.message })
  }
}
