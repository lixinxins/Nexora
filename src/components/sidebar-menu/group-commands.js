import { newConnections } from './area-commands'
import { action, divider } from './actions'
import { backend } from '@/services/backend'
import {
  Folders,
  FolderPlus,
  CaretDown,
  CaretRight,
  PencilSimple,
  ArrowsClockwise,
  Trash
} from '@phosphor-icons/react'
export function getConnectionGroupCommands(ctx) {
  return [
    ...newConnections(ctx.menu.group.category, ctx.menu.group.id),
    divider('manage'),
    action('new-group', '新增分组', FolderPlus, () => ctx.dialogActions.createConnectionGroup()),
    action('manage-groups', '分组管理', Folders, () => ctx.dialogActions.setShowConnectionGroupDialog(true)),
    // ── 重命名分组 ──
    {
      id: 'cgroup-rename',
      label: '重命名分组',
      icon: PencilSimple,
      visible: (menu) => menu.kind === 'connectionGroup',
      execute: async (menu, c) => {
        if (menu.kind !== 'connectionGroup') return
        const group = menu.group
        const newName = await c.showInputDialog({
          title: '重命名分组',
          defaultValue: group.name,
          confirmLabel: '保存'
        })
        if (
          c.connectionGroups.some((g) => g.category === group.category && g.id !== group.id && g.name === newName)
        ) {
          c.showToast('error', '分组名称已存在')
          return
        }
        if (newName && newName.trim() && newName.trim() !== group.name) {
          const result = await backend.connections.renameGroup(group.id, newName.trim())
          if (!result.success) c.showToast('error', result.message)
          else c.onRefreshConnections()
        }
        c.close()
      }
    },
    // ── 展开当前分组 ──
    {
      id: 'cgroup-expand-all',
      label: '展开分组',
      icon: CaretDown,
      visible: (menu) => menu.kind === 'connectionGroup' && ctx.collapsedConnectionGroups.has(menu.group.id),
      execute: (menu, c) => {
        if (menu.kind !== 'connectionGroup') return
        c.onExpandConnectionGroup(menu.group.id)
        c.close()
      }
    },
    // ── 收起当前分组 ──
    {
      id: 'cgroup-collapse-all',
      label: '收起分组',
      icon: CaretRight,
      visible: (menu) => menu.kind === 'connectionGroup' && !ctx.collapsedConnectionGroups.has(menu.group.id),
      execute: (menu, c) => {
        if (menu.kind !== 'connectionGroup') return
        c.onCollapseConnectionGroup(menu.group.id)
        c.close()
      }
    },
    action('refresh', '刷新', ArrowsClockwise, ctx.onRefreshConnections),
    // ── 分隔线 ──
    {
      id: 'cgroup-sep-1',
      label: '__separator__',
      visible: () => true,
      execute: () => {}
    },
    // ── 删除分组 ──
    {
      id: 'cgroup-delete',
      label: '删除分组',
      icon: Trash,
      danger: true,
      visible: (menu) => menu.kind === 'connectionGroup',
      execute: async (menu, c) => {
        if (menu.kind !== 'connectionGroup') return
        const group = menu.group
        const confirmed = await c.confirm({
          title: '删除分组',
          message: `确定要删除分组【${group.name}】吗？`,
          detail: '分组内的连接将移至"未分组"，此操作不可撤销。',
          confirmLabel: '确认删除分组'
        })
        c.close()
        if (confirmed) {
          const result = await backend.connections.deleteGroup(group.id)
          if (result.success) c.onRefreshConnections()
          else c.showToast('error', result.message)
        }
      }
    }
  ]
}
