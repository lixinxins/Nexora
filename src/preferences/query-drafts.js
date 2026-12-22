const storageKey = 'nexora.sql.drafts.v1'
export function readDrafts() {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(list) ? list.filter((d) => typeof d?.sql === 'string' && typeof d.id === 'string') : []
  } catch {
    return []
  }
}
export function saveDraft(id, sql, context) {
  const list = readDrafts().filter((draft) => draft.id !== id)
  const { connectionId, connectionName, databaseName } = context
  if (sql.trim()) list.unshift({ id, sql, connectionId, connectionName, databaseName, updated: Date.now() })
  localStorage.setItem(storageKey, JSON.stringify(list.slice(0, 20)))
}
export function removeDraft(id) {
  pending.get(id)?.()
  try {
    const list = readDrafts()
    if (list.some((d) => d.id === id))
      localStorage.setItem(storageKey, JSON.stringify(list.filter((d) => d.id !== id)))
  } catch {
    /* 草稿清理失败不影响已单独保存的命名查询。 */
  }
}
// 清除草稿时同时撤销尚未写入的自动保存任务，避免退出时又把草稿写回。
const pending = new Map()
export function scheduleDraft(id, write) {
  pending.get(id)?.()
  const cancel = () => {
    clearTimeout(timer)
    window.removeEventListener('pagehide', flush)
    if (pending.get(id) === cancel) pending.delete(id)
  }
  const flush = () => {
    cancel()
    write()
  }
  const timer = setTimeout(flush, 450)
  pending.set(id, cancel)
  window.addEventListener('pagehide', flush)
  return cancel
}
export function clearDrafts() {
  for (const cancel of pending.values()) cancel()
  localStorage.removeItem(storageKey)
}
