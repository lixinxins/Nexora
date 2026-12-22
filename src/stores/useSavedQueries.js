import { useQueryTabsStore } from './tabs/useQueryTabs'
import { create } from 'zustand'
import { backend } from '@/services/backend'

export function queryScope(connection, databaseName) {
  return JSON.stringify([connection.engine, connection.queryNamespace ?? connection.id, databaseName])
}

// 每个操作都返回完整列表。串行更新，避免较慢的读取覆盖刚保存的查询。
let pending = Promise.resolve()
function enqueue(operation) {
  const result = pending.then(operation)
  pending = result.catch(() => {})
  return result
}

export const useSavedQueries = create((set) => {
  function replace(items) {
    if (!Array.isArray(items)) throw Error('保存的查询列表格式异常')
    set({ items, error: '' })
    useQueryTabsStore.getState().syncSavedQueries(items)
  }
  return {
    items: [],
    error: '',
    reload: () =>
      enqueue(async () => {
        try {
          replace(await backend.savedQueries.list())
        } catch (err) {
          set({ error: err.message })
          throw err
        }
      }),
    remove: (query) => enqueue(async () => replace(await backend.savedQueries.remove(query))),
    save: (input) =>
      enqueue(async () => {
        const result = await backend.savedQueries.save(input)
        if (!result?.saved) throw Error(result?.message || '未收到保存后的查询')
        replace(result.items)
        return result.saved
      })
  }
})

// 首次加载的错误由侧栏展示，手动刷新仍向调用方报告失败。
void useSavedQueries
  .getState()
  .reload()
  .catch(() => {})
