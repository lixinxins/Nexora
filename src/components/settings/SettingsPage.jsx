import { readDrafts, clearDrafts } from '../../preferences/query-drafts'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowCounterClockwise,
  Briefcase,
  Check,
  Code,
  Database,
  FileText,
  GearSix,
  HardDrives,
  Info,
  Keyboard,
  MagnifyingGlass,
  PaintBrush,
  ShieldCheck,
  Table,
  TerminalWindow,
  X
} from '@phosphor-icons/react'
import { pages, connectionKeys, shortcuts } from '../../preferences/catalog'
import {
  usePreferences,
  shortcutLabel,
  shortcutValue,
  validValue,
  parsePreferences
} from '../../stores/usePreferences'
import { useConnectionStore, useDialogStore, useUIStore, useTabStore } from '../../stores'
import { useConfirmDialog } from '../ConfirmDialog'
import { useToast } from '../../contexts/ToastContext'
import { isRemote } from '../../utils/workspace-sections'
import { clearRequestCache, requestCacheSize } from '../../utils/request-cache'
import { backend } from '../../services/backend'
import { LS_KEYS } from '../../utils/localStorage-keys'
import logo from '../../assets/nexora.svg'
import license from '../../preferences/LICENSE.txt?raw'
import { preferenceText } from '../../preferences/english'

const icons = {
  general: GearSix,
  appearance: PaintBrush,
  shortcuts: Keyboard,
  database: Database,
  sql: Code,
  grid: Table,
  remote: TerminalWindow,
  docs: FileText,
  tools: Briefcase,
  security: ShieldCheck,
  data: HardDrives,
  about: Info
}

function TextControl({ row, value, change }) {
  const [draft, setDraft] = useState(String(value))
  const number = row.min != null
  const { showToast } = useToast()
  useEffect(() => setDraft(String(value)), [value])
  function commit() {
    const next = number ? Number(draft) : draft.trim()
    if ((number && !draft.trim()) || !validValue(row, next)) {
      showToast('error', number ? row.label + ' · ' + row.min + ' – ' + row.max + ' ' + row.unit : '输入内容过长')
      setDraft(String(value))
      return
    }
    setDraft(String(next === value || change(next) ? next : value))
  }
  return (
    <div className="np-text">
      <input
        type={number ? 'number' : 'text'}
        maxLength={number ? undefined : 512}
        min={row.min}
        max={row.max}
        aria-label={row.label}
        placeholder={number ? undefined : '使用系统默认值'}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') setDraft(String(value))
        }}
      />
      {row.unit && <span>{row.unit}</span>}
    </div>
  )
}

function Shortcut({ row, value, change }) {
  const [recording, setRecording] = useState(false)
  const { showToast } = useToast()
  return (
    <button
      type="button"
      className="np-key"
      aria-label={row.label}
      data-recording={recording}
      onClick={(e) => {
        e.currentTarget.focus()
        setRecording(true)
      }}
      onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        if (!recording || e.key === 'Tab') return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return setRecording(false)
        if (['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) return
        const binding = shortcutValue(e)
        const conflict = shortcuts.find(
          (item) => item.key !== row.key && usePreferences.getState().values[item.key] === binding
        )
        if (conflict) return showToast('error', '快捷键已用于 · ' + conflict.label)
        if (!validValue(row, binding)) return showToast('error', '请选择其他组合键，需包含 ⌘ 或 Ctrl')
        if (change(binding)) setRecording(false)
      }}
    >
      {recording ? '请按组合键' : shortcutLabel(value)}
    </button>
  )
}

function Control({ row, value, change, run }) {
  if (row.status) return <span className="np-status">{row.status}</span>
  if (row.id)
    return (
      <button
        type="button"
        className={'np-button ' + (['reset', 'history', 'recent'].includes(row.id) ? 'danger' : '')}
        onClick={() => run(row.id)}
      >
        {row.button}
      </button>
    )
  if (row.shortcut) return <Shortcut row={row} value={value} change={change} />
  if (row.key === 'theme' || row.key === 'accent')
    return (
      <div className={'np-choices ' + row.key} role="group" aria-label={row.label}>
        {row.options.map(([id, label]) => (
          <button
            type="button"
            key={id}
            aria-pressed={value === id}
            data-choice={id}
            aria-label={label}
            title={label}
            onClick={() => change(id)}
          >
            <i>{value === id && <Check weight="bold" />}</i>
            {row.key === 'theme' && label}
          </button>
        ))}
      </div>
    )
  if (row.options)
    return (
      <select
        aria-label={row.label}
        value={value}
        onChange={(e) => change(row.options[e.target.selectedIndex][0])}
      >
        {row.options.map(([id, label]) => (
          <option value={id} key={id}>
            {label}
          </option>
        ))}
      </select>
    )
  if (typeof value === 'boolean')
    return (
      <button
        className="np-switch"
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={row.label}
        onClick={() => change(!value)}
      >
        <span />
      </button>
    )
  return <TextControl row={row} value={value} change={change} />
}

export default function SettingsPage() {
  const [section, setSection] = useState('general')
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState('')
  const [info, setInfo] = useState(null)
  const [details, setDetails] = useState('')
  const [drafts, setDrafts] = useState([])
  const [cacheSize, setCacheSize] = useState(requestCacheSize)
  const { values, overrides, update, inherit, reset, restore, error } = usePreferences()
  const connections = useConnectionStore((s) => s.connections)
  const category = useDialogStore((s) => s.settingsCategory)
  const dialogs = useDialogStore((s) => s.actions)
  const { showToast } = useToast()
  const { confirm, confirmDialog } = useConfirmDialog()
  const file = useRef(null)
  const body = useRef(null)
  const page = pages.find((p) => p.id === section)
  const term = search.trim().toLowerCase()
  const dbOptions = connections.filter((c) => !isRemote(c))
  const currentScope =
    !term && section === 'database' && dbOptions.some((c) => String(c.id) === scope) ? scope : ''
  useEffect(() => {
    backend
      .getAppInfo()
      .then(setInfo)
      .catch(() => {})
  }, [])
  useEffect(() => {
    body.current.scrollTop = 0
    setDetails('')
    setCacheSize(requestCacheSize())
  }, [section, term])
  function navigate(id) {
    setSearch('')
    setSection(id)
    setScope('')
  }
  const hits = (term ? pages : [page])
    .flatMap((p) =>
      p.groups.map((group) => ({
        ...group,
        page: p,
        fields: group.fields.filter(
          (row) =>
            !term ||
            [
              row.label,
              row.hint,
              p.label,
              group.title,
              row.button,
              ...(row.options?.map((option) => option[1]) ?? [])
            ].some(
              (text) =>
                text && (text.toLowerCase().includes(term) || preferenceText[text]?.toLowerCase().includes(term))
            )
        )
      }))
    )
    .filter((group) => group.fields.length)
  const ask = (title, message, confirmLabel = '确认') => confirm({ title, message, confirmLabel })
  async function importFile(event) {
    const input = event.target
    const selected = input.files?.[0]
    input.value = ''
    if (!selected) return
    try {
      if (selected.size > 1024 * 1024) throw Error('偏好文件过大')
      const data = parsePreferences(JSON.parse(await selected.text()))
      if (await ask('导入应用偏好', '将替换当前偏好和快捷键。请仅使用可信的备份文件。', '导入')) {
        if (restore(data)) showToast('success', '已导入应用偏好')
      }
    } catch (err) {
      showToast('error', err instanceof SyntaxError ? '无效的 Nexora 偏好文件' : err.message)
    }
  }
  async function run(id) {
    try {
      if (id === 'drafts') {
        setDrafts(readDrafts())
        setDetails(details === 'drafts' ? '' : 'drafts')
        return
      }
      if (id === 'clearDrafts') {
        if (!(await ask('清空本地 SQL 草稿', '清除本机已保存的 SQL 草稿，保留打开的查询。'))) return
        clearDrafts()
        setDrafts([])
      }
      if (id === 'groups') return dialogs.setShowConnectionGroupDialog(true)
      if (id === 'importConnections') return dialogs.setShowImportConfigDialog(true)
      if (id === 'exportConnections') return dialogs.setShowExportConfigDialog(true)
      if (id === 'import') return file.current.click()
      if (id === 'export') {
        const content = JSON.stringify({ app: 'Nexora', version: 1, values, overrides }, null, 2)
        const result = await backend.saveTextFile({
          content,
          defaultFileName: 'Nexora-preferences.json',
          kind: 'json'
        })
        if (!result.canceled) showToast(result.success ? 'success' : 'error', result.message)
        return
      }
      if (id === 'feedback') return dialogs.setShowAboutDialog(true)
      if (id === 'update') return showToast('info', (await backend.preferences.checkUpdate()).message)
      if (id === 'notes' || id === 'license') return setDetails(details === id ? '' : id)
      if (id === 'cache') {
        if (!(await ask('清理缓存', '下次打开数据时会重新加载，不会删除连接或文档。'))) return
        clearRequestCache()
        setCacheSize(0)
      }
      if (id === 'recent') {
        if (!(await ask('清除最近使用记录', '仅移除最近使用的连接记录，不影响连接配置。'))) return
        localStorage.removeItem(LS_KEYS.RECENT_CONNECTIONS)
        useUIStore.setState({ recentConnections: [] })
      }
      if (id === 'history') {
        if (!(await ask('清除 SQL 执行历史', '将删除当前会话的 SQL 历史，此操作无法撤销。'))) return
        const result = await backend.queries.clearHistory()
        if (!result.success) throw Error(result.message)
      }
      if (id === 'reset' || id === 'resetPage') {
        const all = id === 'reset'
        const msg = all
          ? '恢复所有偏好和快捷键，清除单独连接的覆盖值，保留连接与文档。'
          : currentScope
            ? '移除此连接的单独配置，恢复使用全局设置。'
            : '此分类的偏好将恢复为默认值。'
        if (!(await ask(all ? '恢复全部默认设置' : '恢复当前页默认设置', msg, '恢复默认'))) return
        if (!reset(all ? null : page, currentScope)) return
      }
      showToast('success', '操作成功')
    } catch (err) {
      showToast('error', err.message)
    }
  }

  return (
    <section className="np-settings" aria-label="偏好设置">
      <aside>
        <h1>
          <GearSix weight="duotone" />
          设置
        </h1>
        <div className="np-search">
          <MagnifyingGlass />
          <input
            aria-label="搜索设置"
            placeholder="搜索设置"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSearch('')
            }}
          />
          {search && (
            <button type="button" aria-label="清空搜索" onClick={() => setSearch('')}>
              <X />
            </button>
          )}
        </div>
        <nav aria-label="设置分类">
          {[...new Set(pages.map((p) => p.category))].map((category) => (
            <div key={category}>
              <h3>{category}</h3>
              {pages
                .filter((p) => p.category === category)
                .map(({ id, label }) => {
                  const Icon = icons[id]
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-current={!term && section === id ? 'page' : undefined}
                      onClick={() => navigate(id)}
                    >
                      <Icon />
                      {label}
                    </button>
                  )
                })}
            </div>
          ))}
        </nav>
      </aside>
      <div className="np-scroll" ref={body}>
        <div className="np-body">
          <header>
            <h2>{term ? '搜索结果' : page.label}</h2>
            {!term && page.groups.some((g) => g.fields.some((r) => r.key)) && (
              <button className="np-reset" type="button" onClick={() => run('resetPage')}>
                <ArrowCounterClockwise />
                {currentScope ? '移除连接覆盖' : '恢复当前页默认设置'}
              </button>
            )}
          </header>
          {error && (
            <p role="alert" className="np-error">
              {error}
            </p>
          )}
          {!term && section === 'about' && (
            <div className="np-about">
              <img src={logo} alt="" />
              <div>
                <strong>Nexora</strong>
                <p>
                  {info?.version && 'v' + info.version} · {info?.platform}
                </p>
              </div>
            </div>
          )}
          {hits.map((group) => {
            const poolGroup = group.title === '数据库连接池'
            const scoped = group.page.id === 'database' && (group.title === '连接与缓存' || poolGroup) && !term
            const localPool = poolGroup && currentScope && ['SQLite', 'DuckDB'].includes(
              dbOptions.find((c) => String(c.id) === currentScope)?.engine
            )
            return (
              <section className="np-group" key={group.page.id + group.title}>
                <div className="np-heading">
                  {term && (
                    <button type="button" onClick={() => navigate(group.page.id)}>
                      {group.page.label} ›
                    </button>
                  )}
                  <h3>{group.title}</h3>
                  {scoped && (
                    <select value={currentScope} aria-label="设置范围" onChange={(e) => setScope(e.target.value)}>
                      <option value="">全局默认值</option>
                      {dbOptions.map((c) => (
                        <option value={c.id} key={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {group.title === '连接管理' && (
                    <select
                      aria-label="连接类型"
                      value={category}
                      onChange={(e) => useDialogStore.setState({ settingsCategory: e.target.value })}
                    >
                      <option value="database">数据库连接</option>
                      <option value="ssh">远程连接</option>
                    </select>
                  )}
                </div>
                <div className="np-card">
                  {localPool && (
                    <div className="np-row">
                      <div className="np-label">
                        <strong>本地数据库</strong>
                        <small>SQLite 和 DuckDB 复用本地数据库句柄，不占用网络连接池。</small>
                      </div>
                    </div>
                  )}
                  {!localPool && group.fields.map((row) => {
                    const key = row.key
                    if (key === 'poolGlobalMax' && currentScope) return null
                    const connectionId = connectionKeys.includes(key) ? currentScope : ''
                    const custom = connectionId && Object.hasOwn(overrides[connectionId] ?? {}, key)
                    const value = custom ? overrides[connectionId][key] : values[key]
                    return (
                      <div key={key || row.label} className={'np-row ' + (key === 'theme' ? 'np-theme' : '')}>
                        <div className="np-label">
                          <strong>{row.label}</strong>
                          {row.mock && <em title="只保存偏好，当前模拟服务不执行此操作">模拟</em>}
                          {connectionId && <em>{custom ? '已覆盖' : '跟随全局'}</em>}
                          {custom && (
                            <button
                              type="button"
                              className="np-inherit"
                              title="恢复跟随全局"
                              aria-label={row.label + ' · 恢复跟随全局'}
                              onClick={() => inherit(key, connectionId)}
                            >
                              <ArrowCounterClockwise />
                            </button>
                          )}
                          {row.hint && <small>{row.hint}</small>}
                          {row.id === 'cache' && <small>{cacheSize} 项</small>}
                        </div>
                        <Control row={row} value={value} run={run} change={(v) => update(key, v, connectionId)} />
                        {row.id === 'drafts' && details === 'drafts' && (
                          <div className="np-drafts">
                            {drafts.length === 0
                              ? '暂无本地草稿'
                              : drafts.map((d) => (
                                  <button
                                    key={d.id}
                                    type="button"
                                    onClick={() => {
                                      const activeDraft = useQueryTabsStore
                                        .getState()
                                        .queryTabs.find((tab) => (tab.context.draftId || tab.id) === d.id)
                                      if (activeDraft) {
                                        useTabStore
                                          .getState()
                                          .activateWorkspaceTab({ kind: 'queries', id: activeDraft.id })
                                        return
                                      }
                                      const conn = dbOptions.find(
                                        (item) => item.id === d.connectionId && item.name === d.connectionName
                                      )
                                      useQueryTabsStore.getState().addQueryTab({
                                        connectionId: conn?.id ?? null,
                                        connectionName: conn?.name ?? '',
                                        databaseName: conn ? d.databaseName : '',
                                        initialSql: d.sql,
                                        draftId: d.id,
                                        autoRun: false
                                      })
                                    }}
                                  >
                                    <code>{d.sql.slice(0, 90)}</code>
                                    <small>{new Date(d.updated).toLocaleString()}</small>
                                  </button>
                                ))}
                            {!!drafts.length && (
                              <button
                                type="button"
                                className="np-button danger"
                                onClick={() => run('clearDrafts')}
                              >
                                清空本地 SQL 草稿
                              </button>
                            )}
                          </div>
                        )}
                        {details && details !== 'drafts' && details === row.id && (
                          <pre>
                            {details === 'license'
                              ? license
                              : 'Nexora ' + (info?.version ?? '') + '\n独立设置中心、工具箱、表格筛选与数据导出'}
                          </pre>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
          {!hits.length && <div className="np-empty">没有匹配的设置</div>}
          {hits.some((g) => g.fields.some((r) => r.mock)) && (
            <p className="np-foot">标记为“模拟”的选项仅保存偏好，暂不执行后台操作。</p>
          )}
        </div>
      </div>
      <input type="file" hidden ref={file} accept=".json,application/json" onChange={importFile} />
      {confirmDialog}
    </section>
  )
}
