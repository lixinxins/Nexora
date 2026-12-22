import { invalidateCachePrefix } from '../../utils/request-cache.js'

const groupKey = 'nexora.connection-groups.v1'
let worker
let sequence = 0
const pending = new Map()
function start() {
  const instance = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  // 在列表和连接请求排队前先恢复分组，避免短暂显示为未分组。
  try {
    const initialGroups = JSON.parse(localStorage.getItem(groupKey) || 'null')
    if (initialGroups) instance.postMessage({ initialGroups })
  } catch {
    /* 无法访问历史分组时，仍可使用当前会话。 */
  }
  instance.onmessage = ({ data: { id, result, error, groupState } }) => {
    if (groupState) {
      try {
        localStorage.setItem(groupKey, JSON.stringify(groupState))
      } catch {
        window.dispatchEvent(new Event('nexora:group-storage-error'))
      }
    }
    const request = pending.get(id)
    if (!request) return
    pending.delete(id)
    if (error) request.reject(new Error(error))
    else request.resolve(result)
  }
  instance.onerror = (e) => {
    for (const req of pending.values()) req.reject(new Error(e.message || '模拟服务启动失败'))
    pending.clear()
    instance.terminate()
    worker = null
  }
  return instance
}
function request(group, method, args) {
  return new Promise((resolve, reject) => {
    worker ??= start()
    const id = ++sequence
    worker.postMessage({ id, group, method, args })
    pending.set(id, { resolve, reject })
  })
}
// Lists and snapshots return their payload directly. Actions return a result envelope.
export function methods(group, actions, reads = []) {
  return Object.fromEntries(
    [...actions, ...reads].map((method) => [
      method,
      async (...args) => {
        if (reads.includes(method)) return request(group, method, args)
        try {
          const result = await request(group, method, args)
          if (
            (group !== 'sidebar' || method === 'deleteObject') &&
            ![
              'setGroup',
              'updateGroupMembers',
              'createGroup',
              'deleteGroup',
              'renameGroup',
              'browse',
              'countPage',
              'readCells',
              'rebasePage',
              'releasePage',
              'readData',
              'getDefinition',
              'getDesign',
              'planDesign',
              'previewExportSql',
              'listCharsets',
              'getProcessList',
              'test',
              'testUpdate'
            ].includes(method)
          ) {
            invalidateCachePrefix('db-meta:')
            invalidateCachePrefix('table-data:')
          }
          return { success: true, message: '模拟操作成功', ...result }
        } catch (e) {
          return { success: false, message: e.message }
        }
      }
    ])
  )
}
