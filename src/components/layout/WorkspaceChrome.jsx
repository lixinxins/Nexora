import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  Code,
  Database,
  Desktop,
  FileText,
  Gear,
  House,
  Info,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  Table,
  TerminalWindow,
  X
} from '@phosphor-icons/react'
import logo from '../../assets/nexora.svg'
import {
  useConnectionStore,
  useDatabaseTabsStore,
  useDialogStore,
  useDocTabsStore,
  useTableDataTabsStore,
  useTabStore,
  useTerminalTabsStore,
  useUIStore
} from '../../stores'
import { useToast } from '../../contexts/ToastContext'
import { useMacTitlebarInset } from '../../hooks/useMacTitlebarInset'
import { hasOpenOverlay } from '../../stores/useOverlayStore'

import { isRemote, isStandalone } from '../../utils/workspace-sections'
import { navigation, openSection, toolbox } from './navigation'
import { usePreference, shortcutLabel, shortcutValue, getPreference } from '../../stores/usePreferences'
import { toolboxItems } from '../advanced-tools/catalog'

import { CommandBar, useMenus } from './CommandBar'
import { invokeCommand } from './commands'
import { useJobs } from '../advanced-tools/jobs'
import { ListChecks } from '@phosphor-icons/react'

const titles = { search: '搜索或输入命令', remote: '新建远程连接' }

export function ActivityRail({ section }) {
  const transferBusy = useTabStore((s) => s.transferBusy)
  return (
    <nav className="nx-rail" aria-label="功能导航">
      {navigation.map(({ key, label, icon: Icon }) => (
        <button
          type="button"
          key={key}
          title={key === toolbox.key && transferBusy ? '后台任务运行中' : label}
          aria-label={label}
          aria-pressed={section === key}
          onClick={() => openSection(key)}
        >
          <Icon weight={section === key ? 'bold' : 'regular'} />
          {key === toolbox.key && transferBusy && (
            <span className="nx-transfer-busy" role="status" aria-label="后台任务运行中" />
          )}
        </button>
      ))}
      <button
        className="nx-rail-settings"
        aria-pressed={section === 'settings'}
        type="button"
        title="偏好设置"
        aria-label="偏好设置"
        onClick={() => openSection('settings')}
      >
        <Gear weight={section === 'settings' ? 'bold' : 'regular'} />
      </button>
    </nav>
  )
}

export function AppHeader({ section, isMacOS, onQuery }) {
  const menus = useMenus(section, onQuery)
  const count = useJobs(s => Object.keys(s.live).length)
  const reserveWindowControls = useMacTitlebarInset(isMacOS)
  const collapsed = useUIStore((s) => s.sidebarCollapsed)
  const toggle = useUIStore((s) => s.actions.toggleSidebarCollapsed)
  const dialogs = useDialogStore((s) => s.actions)
  const palette = useDialogStore((s) => s.palette)
  const searchKey = usePreference('keySearch')
  useEffect(() => {
    const handleKey = (event) => {
      if (event.isComposing || event.defaultPrevented || event.target.closest?.('[data-recording=true]')) return
      const key = shortcutValue(event)
      if (!key || hasOpenOverlay()) return
      if (section==='doc'&&key===getPreference('keySearch')) {
        useDocTabsStore.getState().library('all')
        requestAnimationFrame(()=>document.querySelector('.lib-query')?.focus())
      } else if (section==='doc'&&key===getPreference('keyNew')) {
        useDocTabsStore.getState().openDocTab({title:'未命名文档',content:'',connectionName:'',databaseName:''})
      } else if (key === getPreference('keySearch')) dialogs.setPalette('search')
      else if (key === getPreference('keySettings')) openSection('settings')
      else if (key === getPreference('keySidebar') && section==='toolbox') invokeCommand('sidebar')
      else if (key === getPreference('keySidebar') && !isStandalone(section)) toggle()
      else if (key === getPreference('keyNew')) onQuery()
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [dialogs, section, toggle, onQuery])
  return (
    <>
      <header className={'nx-header' + (reserveWindowControls ? ' mac-overlay' : '')} data-tauri-drag-region>
        <div className="nx-brand" data-tauri-drag-region>
          <img src={logo} alt="" draggable={false} />
          Nexora
        </div>
        <button type="button" className="nx-command-trigger" onClick={() => dialogs.setPalette('search')}>
          <MagnifyingGlass />
          <span>搜索或输入命令</span>
          <kbd>{shortcutLabel(searchKey)}</kbd>
        </button>
        <div className="nx-header-actions" data-tauri-drag-region>
          {count>0 && <button className="wb-count" title="查看后台任务" onClick={()=>useTabStore.getState().openTool('tasks')}><ListChecks/>{count}</button>}
          {!isStandalone(section) && (
            <button
              type="button"
              title={collapsed ? '展开资源管理器' : '收起资源管理器'}
              aria-label="切换资源管理器"
              aria-expanded={!collapsed}
              onClick={toggle}
            >
              <SidebarSimple />
            </button>
          )}
          <button
            type="button"
            title="关于 Nexora"
            aria-label="关于 Nexora"
            className="nx-avatar"
            onClick={() => dialogs.setShowAboutDialog(true)}
          >
            NX
          </button>
        </div>
      </header>
      <CommandBar menus={menus} isMacOS={isMacOS}/>
      {palette && (
        <CommandPalette
          key={palette}
          menus={menus}
          mode={palette}
          section={section}
          onQuery={onQuery}
          close={() => dialogs.setPalette(null)}
        />
      )}
    </>
  )
}

function CommandPalette({ mode, section, onQuery, close, menus }) {
  const panel = useRef(null)
  const [search, setSearch] = useState('')
  const [index, setIndex] = useState(0)
  const connections = useConnectionStore((s) => s.connections)
  const documents = useDocTabsStore((s) => s.documents)
  const dialogs = useDialogStore((s) => s.actions)
  const { showToast } = useToast()
  const options = []
  const add = (icon, label, run, hint = '') => {
    if ((label + ' ' + hint).toLowerCase().includes(search.trim().toLowerCase()) && options.length < 70)
      options.push({ icon, label, run, hint })
  }
  if (mode === 'search') {
    if (section === 'welcome') {
      for (const { key, label, icon } of navigation) {
        if (key !== 'welcome') add(icon, label, () => openSection(key))
      }
    } else {
      add(House, '欢迎页', () => openSection('welcome'))
      if (section === 'ssh' || section === 'doc') {
        add(section === 'ssh' ? TerminalWindow : FileText, section === 'ssh' ? '远程连接首页' : '文档首页', () =>
          openSection(section)
        )
      }
    }
    if (section === 'database') {
      add(Code, '新建查询', onQuery, 'SQL')
      add(Plus, '新建数据库连接', () => dialogs.newConnection('database'))
    }
    if (section === 'database' || isStandalone(section)) {
      if (section !== 'welcome') {
        add(toolbox.icon, toolbox.label, () => openSection('toolbox'))
      }
      for (const { mode: toolMode, label, icon } of toolboxItems) {
        add(icon, label, () => menus.exec(menus.entries[toolMode]), '工具箱')
      }
    }
  }
  if (section === 'ssh') {
    add(TerminalWindow, '新建 SSH 连接', () => dialogs.newConnection('ssh'))
    add(Desktop, '新建远程桌面连接', () => dialogs.newConnection('rdp'), 'RDP')
  } else if (section === 'doc') {
    add(Plus, '打开或新建文档', () => dialogs.setDocumentPicker(true))
  }
  if (mode === 'search') {
    add(Gear, '偏好设置', () => openSection('settings'))
    add(Info, '关于 Nexora', () => dialogs.setShowAboutDialog(true))
    if (search.trim()) for (const item of Object.values(menus.entries)) {
      if (item.enabled && !options.some(o => o.label === item.label))
        add(item.icon, item.label, () => menus.exec(item), '命令')
    }
    if (section === 'doc') {
      for (const doc of documents.filter(d=>!d.trashedAt))
        add(FileText, doc.title, () => useDocTabsStore.getState().reopenDoc(doc.id), doc.kind || 'Markdown')
    } else if (!isStandalone(section)) {
      for (const conn of connections) {
        if (isRemote(conn) !== (section === 'ssh')) continue
        if (section === 'ssh') {
          add(
            conn.engine === 'RDP' ? Desktop : TerminalWindow,
            conn.name,
            () => useTerminalTabsStore.getState().openSshTerminal(conn, 'open'),
            conn.engine + ' · ' + conn.host
          )
          continue
        }
        add(
          Database,
          conn.name,
          async () => {
            if (!conn.open) {
              const result = await useConnectionStore.getState().actions.toggleConnection(conn)
              if (!result.success) throw Error(result.message)
            }
            if (useTabStore.getState().activeSection !== 'database') return
            const live = useConnectionStore.getState().connections.find((item) => item.id === conn.id)
            const db = live?.databases.find((d) => d.name === live.defaultDatabase) ?? live?.databases[0]
            if (db) useDatabaseTabsStore.getState().openDatabaseOverview(live, db)
            else showToast('info', '此连接还没有数据库')
          },
          conn.engine
        )
        if (!conn.open) continue
        for (const db of conn.databases) {
          add(Database, db.name, () => useDatabaseTabsStore.getState().openDatabaseOverview(conn, db), conn.name)
          const sources = db.schemas?.length ? db.schemas : [{ tables: db.tables }]
          for (const source of sources) {
            for (const table of source.tables) {
              if (options.length >= 70) break
              add(
                Table,
                table.name,
                () =>
                  useTableDataTabsStore
                    .getState()
                    .openTableData(conn, db, { ...table, schemaName: source.name ?? table.schemaName }),
                [conn.name, db.name, source.name].filter(Boolean).join(' / ')
              )
            }
          }
        }
      }
    }
  }
  const current = Math.min(index, options.length - 1)
  useLayoutEffect(() => {
    const el = panel.current
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    panel.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, search])
  async function run(option) {
    if (!option) return
    panel.current.close()
    close()
    try {
      await option.run()
    } catch (error) {
      showToast('error', error.message || '操作失败')
    }
  }
  return (
    <dialog
      className="nx-palette"
      ref={panel}
      aria-label={titles[mode]}
      onCancel={close}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="nx-palette-input">
        <MagnifyingGlass />
        <input
          value={search}
          aria-label={titles[mode]}
          role="combobox"
          aria-expanded="true"
          aria-controls="nx-commands"
          aria-activedescendant={current >= 0 ? 'nx-cmd-' + current : undefined}
          placeholder={titles[mode]}
          onChange={(event) => {
            setSearch(event.target.value)
            setIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void run(options[current])
            }
            if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault()
              setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
            }
          }}
        />
        <button type="button" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <div role="listbox" id="nx-commands">
        {options.map(({ label, icon: Icon, hint }, i) => (
          <button
            key={i}
            type="button"
            role="option"
            tabIndex={-1}
            id={'nx-cmd-' + i}
            aria-selected={current === i}
            onClick={() => void run(options[i])}
          >
            <Icon />
            <span>{label}</span>
            <small>{hint}</small>
            {current === i && <Check />}
          </button>
        ))}
        {!options.length && <p>未找到匹配项</p>}
      </div>
    </dialog>
  )
}
