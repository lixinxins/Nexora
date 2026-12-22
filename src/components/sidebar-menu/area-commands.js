import {
  ArrowsClockwise,
  CaretDown,
  CaretRight,
  DownloadSimple,
  FolderPlus,
  UploadSimple
} from '@phosphor-icons/react'
import { action, divider, createConnection } from './actions'
export function newConnections(category, groupId) {
  return [
    category !== 'ssh' && createConnection('database', '新建数据库连接', groupId),
    category !== 'database' && createConnection('ssh', '新建 SSH 连接', groupId),
    category !== 'database' && createConnection('rdp', '新建远程桌面连接', groupId)
  ]
}
export function getSidebarBlankCommands(c) {
  return [
    ...newConnections(c.menu.category),
    action('group', '新建分组', FolderPlus, () => c.dialogActions.createConnectionGroup()),
    action('manage-groups', '分组管理', FolderPlus, () => c.dialogActions.setShowConnectionGroupDialog(true)),
    divider('file'),
    action('import', '导入连接配置', UploadSimple, () => c.dialogActions.setShowImportConfigDialog(true)),
    action('export', '导出连接配置', DownloadSimple, () => c.dialogActions.setShowExportConfigDialog(true)),
    divider('tree'),
    action('expand', '全部展开', CaretDown, () => c.onExpandAllGroups(c.menu.category)),
    action('collapse', '全部折叠', CaretRight, () => c.onCollapseAllGroups(c.menu.category)),
    action('refresh', '刷新', ArrowsClockwise, c.onRefreshConnections)
  ]
}
