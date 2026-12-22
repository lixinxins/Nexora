import { Briefcase, Database, FileText, House, TerminalWindow } from '@phosphor-icons/react'
import { useTabStore, useUIStore } from '../../stores'

import { isStandalone } from '../../utils/workspace-sections'

export const resourceSections = [
  {
    key: 'database',
    label: '数据库',
    icon: Database,
    description: '浏览数据表、编辑记录和运行 SQL',
    action: '新建查询'
  },
  {
    key: 'ssh',
    label: '远程连接',
    icon: TerminalWindow,
    description: '使用 SSH 终端或远程桌面',
    action: '新建远程连接'
  },
  {
    key: 'doc',
    label: '文档',
    icon: FileText,
    description: '编写 Markdown 和预览本地文件',
    action: '打开或新建文档'
  }
]

export const toolbox = { key: 'toolbox', label: '工具箱', icon: Briefcase }

export const navigation = [{ key: 'welcome', label: '欢迎页', icon: House }, ...resourceSections, toolbox]

export function openSection(key) {
  const tabs = useTabStore.getState()
  if (key === 'toolbox') return tabs.switchSection('toolbox')
  if (key === tabs.activeSection && (key === 'ssh' || key === 'doc')) {
    tabs.activateWorkspaceTab(null)
  } else {
    tabs.switchSection(key)
  }
  const ui = useUIStore.getState()
  if (!isStandalone(key) && ui.sidebarCollapsed) ui.actions.setSidebarCollapsed(false)
}
