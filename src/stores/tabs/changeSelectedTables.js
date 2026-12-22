import { backend } from '@/services/backend'
import { affectedTableTabs, syncChangedTables } from './tableChanges'
import { useConnectionStore } from '../useConnectionStore'

export async function changeSelectedTables(
  connection,
  database,
  selected,
  action,
  { confirm, showToast },
  clearSelection
) {
  if (!selected.length) return
  const names = selected.map((t) => t.name)
  const label = action === 'delete' ? '删除' : '清空'
  if (affectedTableTabs(connection.id, database.name, selected).dirty) {
    showToast('warning', '所选表有未保存的修改，请先保存或取消修改。')
    return
  }
  if (
    !(await confirm({
      title: '批量' + label + '数据表',
      message: '确认' + label + '选中的 ' + names.length + ' 张表吗？',
      detail: names.join('、') + (action === 'delete' ? '。将删除表结构和数据。' : '。将清空记录并保留表结构。'),
      confirmLabel: '确认' + label
    }))
  )
    return
  try {
    const result = await backend.tables.changeTables({
      connectionId: connection.id,
      databaseName: database.name,
      names,
      schemaName: selected[0]?.schemaName,
      action
    })
    if (!result.success) {
      showToast('error', result.message)
      return
    }
    clearSelection()
    syncChangedTables(connection.id, database.name, selected, action)
    await useConnectionStore.getState().actions.refreshDatabase(connection.id, database.name)
    showToast('success', '已' + label + ' ' + names.length + ' 张表')
  } catch (error) {
    showToast('error', error.message)
  }
}
