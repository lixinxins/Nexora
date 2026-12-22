import { approveTableLeave } from '../utils/table-guards'
import { useQuerySave } from '../components/query/QuerySaveProvider'
import { approveQueryClose } from './useQueryClose'
import { useState } from 'react'
import { useGlobalCloseMenu } from './useGlobalCloseMenu'
import { useConfirmDialog } from '../components/ConfirmDialog'
import { useDocTabsStore } from '../stores/tabs/useDocTabs'
import { useTableDesignerTabsStore } from '../stores/tabs/useTableDesignerTabs'

export function useTabContextMenu(tabs) {
  const saveQuery = useQuerySave()
  const [menu, setMenu] = useState(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const index = menu ? tabs.findIndex((t) => t.id === menu.id) : -1
  function openTabContextMenu(event, tab) {
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      id: tab.id,
      x: Math.min(event.clientX, window.innerWidth - 196),
      y: Math.min(event.clientY, window.innerHeight - 196)
    })
  }
  useGlobalCloseMenu(!!menu, () => setMenu(null), '.tab-context-menu')

  async function closeTabs(items) {
    setMenu(null)
    const targets = items.filter((t) => !t.pinned)
    if (!targets.length) return
    if (targets.length === 1 && targets[0].kind === 'tables') return targets[0].close()
    const drafts = useDocTabsStore.getState().draftStatus
    const dirty = targets.filter(
      (t) =>
        t.kind !== 'data' &&
        t.kind !== 'queries' &&
        (t.kind === 'doc' ? ['error', 'saving'].includes(drafts[t.id]) : t.dirty)
    )
    if (
      dirty.length &&
      !(await confirm({
        title: '关闭未保存的标签页？',
        message: dirty.map((t) => t.label).join('、'),
        detail: '未保存的更改可能丢失。',
        confirmLabel: '继续关闭'
      }))
    )
      return
    if (!(await approveTableLeave({ ids: targets.filter((t) => t.kind === 'data').map((t) => t.id) }))) return
    const queries = targets.filter((t) => t.kind === 'queries')
    if (
      queries.length &&
      !(await approveQueryClose(
        queries.map((t) => t.id),
        saveQuery,
        confirm
      ))
    )
      return
    for (const t of targets) {
      if (t.kind === 'tables') useTableDesignerTabsStore.getState().forceCloseTableDesigner(t.id)
      else t.close()
    }
  }
  function run(action) {
    if (index < 0) return setMenu(null)
    if (action === 'duplicate') {
      setMenu(null)
      return tabs[index].duplicate?.()
    }
    closeTabs(
      tabs.filter(
        (_, i) => ({ current: i === index, others: i !== index, left: i < index, right: i > index })[action]
      )
    )
  }
  return { menu, index, openTabContextMenu, closeTabs, run, confirmDialog }
}
