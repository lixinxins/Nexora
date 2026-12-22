import { approveTableLeave } from '../utils/table-guards'
import { useEffect } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  useQueryTabsStore,
  useTabStore,
  useDocTabsStore,
  useTableDataTabsStore,
  useTableDesignerTabsStore
} from '../stores'
import { useConfirmDialog } from '../components/ConfirmDialog'
import { rememberWorkspace } from '../preferences/workspace-session'
import { removeDraft } from '../preferences/query-drafts'

export const hasOtherChanges = (includeTables = true) =>
  useTabStore.getState().transferBusy || Object.values(useTabStore.getState().toolSessions).some(s => s.dirty || s.busy) ||
  (includeTables && useTableDataTabsStore.getState().dirtyDataTabIds.size > 0) ||
  useTableDesignerTabsStore.getState().dirtyTabs.size > 0 ||
  Object.values(useDocTabsStore.getState().draftStatus).some((status) => status !== 'saved')

// 批量关闭时先收集所有选择，中途取消不会关掉前面的标签或删除其自动草稿。
export async function approveQueryClose(ids, saveQuery, confirm) {
  const store = useQueryTabsStore.getState()
  const blocked = ids.find((id) => store.protectedQueries[id])
  if (blocked) {
    await confirm?.({
      title: '查询暂时无法关闭',
      informational: true,
      confirmLabel: '知道了',
      message:
        (store.queryTabs.find((t) => t.id === blocked)?.context.title || '查询') +
        ' · ' +
        store.protectedQueries[blocked],
      detail: '请先停止任务、保存或撤销数据修改，并提交或回滚事务。'
    })
    return false
  }
  const discarded = new Map()
  for (const id of ids) {
    const state = useQueryTabsStore.getState()
    if (!state.dirtyQueryIds.has(id)) continue
    const answer = await saveQuery(id, true)
    if (!answer) return false
    if (answer === 'discard') discarded.set(id, state.sqlById[id])
  }
  const state = useQueryTabsStore.getState()
  if (ids.some((id) => state.protectedQueries[id])) return false
  if (ids.some((id) => state.dirtyQueryIds.has(id) && discarded.get(id) !== state.sqlById[id])) return false
  for (const id of discarded.keys()) {
    const tab = state.queryTabs.find((t) => t.id === id)
    removeDraft(tab?.context.draftId || id)
  }
  return true
}

export function useQueryWindowClose(saveQuery, showToast) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const dirtyTables = useTableDataTabsStore((s) => s.dirtyDataTabIds.size > 0)
  const dirty = useQueryTabsStore((s) => s.dirtyQueryIds.size > 0 || Object.keys(s.protectedQueries).length > 0)
  useEffect(() => {
    if (!isTauri()) return
    let closing = false
    const listener = getCurrentWindow().onCloseRequested(async (event) => {
      if (closing) {
        event.preventDefault()
        return
      }
      closing = true
      try {
        if (
          hasOtherChanges(false) &&
          !(await confirm({
            title: '关闭窗口',
            message: '还有其他未保存的修改或正在进行的任务，关闭窗口可能丢失进度。',
            confirmLabel: '继续关闭'
          }))
        )
          return event.preventDefault()
        if (!(await approveTableLeave())) return event.preventDefault()
        const ids = useQueryTabsStore.getState().queryTabs.map((tab) => tab.id)
        if (!(await approveQueryClose(ids, saveQuery, confirm))) return event.preventDefault()
        rememberWorkspace()
        // Tauri 在回调通过后关闭窗口，无须再次发起关闭请求。
      } catch (err) {
        event.preventDefault()
        showToast('error', err.message)
      } finally {
        closing = false
      }
    })
    listener.catch(() => showToast('error', '无法监听窗口关闭，请先保存查询'))
    return () => {
      void listener.then(
        (unlisten) => unlisten(),
        () => {}
      )
    }
  }, [dirty, dirtyTables, saveQuery, confirm, showToast])
  return confirmDialog
}
