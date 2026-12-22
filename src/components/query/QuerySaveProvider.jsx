import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FloppyDisk, X } from '@phosphor-icons/react'
import { useQueryWindowClose } from '../../hooks/useQueryClose'
import { useDialogFocus, useDialogRequest } from '../../hooks/useDialogRequest'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useSavedQueries, queryScope } from '../../stores/useSavedQueries'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useSidebarStore } from '../../stores/useSidebarStore'
import { useToast } from '../../contexts/ToastContext'
import { isRemote } from '../../utils/workspace-sections'
import { removeDraft } from '../../preferences/query-drafts'

const QuerySaveContext = createContext(null)
export const useQuerySave = () => useContext(QuerySaveContext)

function QuerySaveDialog({ request, finish }) {
  const { tab, sql, closing, label } = request
  const { context } = tab
  const connections = useConnectionStore((s) => s.connections)
  const options = connections
    .filter((c) => !isRemote(c))
    .flatMap((connection) =>
      connection.databases.map((db) => ({
        connection,
        databaseName: db.name,
        scope: queryScope(connection, db.name)
      }))
    )
  const original = options.find(
    (o) => o.connection.id === context.connectionId && o.databaseName === context.databaseName
  )
  const [choice, setChoice] = useState('')
  const destination = original ?? options.find((o) => o.scope === choice)
  const saved = useSavedQueries((s) => s.items.find((q) => q.id === context.savedQueryId))
  const [name, setName] = useState(saved?.name ?? '')
  const [error, setError] = useState('')
  const input = useRef(null)
  const { showToast } = useToast()
  const [saving, setSaving] = useState(false)
  const cancel = () => {
    if (!saving) finish(false)
  }
  useDialogFocus(input, cancel)
  const updating = saved && saved.scope === destination?.scope
  const canSave = !!(sql.trim() && name.trim() && destination)
  async function submit(e) {
    e.preventDefault()
    if (saving || !canSave) return
    const { connection, databaseName, scope } = destination
    const tabs = useQueryTabsStore.getState()
    if (tabs.sqlById[tab.id] !== sql) {
      setError('查询内容已变化，请取消后重新保存')
      return
    }
    let item
    setSaving(true)
    try {
      item = await useSavedQueries.getState().save({ id: updating ? saved.id : undefined, scope, sql, name })
    } catch (err) {
      setSaving(false)
      setError(err.message)
      input.current?.focus()
      return
    }
    if (useQueryTabsStore.getState().sqlById[tab.id] !== sql) {
      setSaving(false)
      setError('已保存提交时的内容，当前查询已变化，请重新保存')
      return
    }
    tabs.markQuerySaved(tab.id, item, connection, databaseName)
    removeDraft(context.draftId || tab.id)
    const dbKey = connection.id + ':' + databaseName
    useSidebarStore.setState((s) => ({
      expandedConnections: new Set(s.expandedConnections).add(connection.id),
      expandedDatabases: new Set(s.expandedDatabases).add(dbKey),
      expandedGroups: new Set(s.expandedGroups).add(dbKey + ':queries')
    }))
    finish(true)
    showToast('success', '查询已保存')
  }
  return createPortal(
    <div className="save-query-backdrop nx-query-save" onMouseDown={cancel}>
      <form
        className="save-query-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="query-save-title"
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <header>
          <span className="save-query-dialog-icon">
            <FloppyDisk weight="duotone" />
          </span>
          <div>
            <h2 id="query-save-title">{closing ? '关闭前保存查询？' : '保存查询'}</h2>
            <p title={label} translate="no">
              {label}
            </p>
          </div>
          <button type="button" aria-label="关闭" disabled={saving} onClick={cancel}>
            <X />
          </button>
        </header>
        <div className="save-query-dialog-body">
          {closing && sql.trim() && <code translate="no">{sql.trim().slice(0, 140)}</code>}
          <label>
            查询名称
            <input
              ref={input}
              readOnly={saving}
              value={name}
              spellCheck={false}
              autoComplete="off"
              maxLength={128}
              placeholder="请输入查询名称"
              onChange={(e) => {
                setName(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault()
              }}
            />
          </label>
          <label>
            保存到
            {original ? (
              <span className="nx-query-destination">
                <span translate="no">
                  {original.connection.name} / {original.databaseName}
                </span>{' '}
                / <span>查询</span>
              </span>
            ) : (
              <select
                disabled={saving}
                value={choice}
                onChange={(e) => {
                  setChoice(e.target.value)
                  setError('')
                }}
              >
                <option value="">请选择数据库</option>
                {options.map((o) => (
                  <option key={o.scope} value={o.scope}>
                    {o.connection.name} / {o.databaseName}
                  </option>
                ))}
              </select>
            )}
          </label>
          <p role="status" className={'save-query-dialog-error' + (error ? ' visible' : '')}>
            {error ||
              (!sql.trim()
                ? '内容为空，不保存将保留原查询。'
                : !options.length
                  ? '请先创建数据库连接'
                  : saved && !updating
                    ? '将保存为新查询，原查询保持不变。'
                    : '查询保存在本机，可从对应数据库的「查询」中打开。')}
          </p>
        </div>
        <footer>
          {closing && (
            <button
              type="button"
              disabled={saving}
              className="save-query-cancel nx-query-discard"
              onClick={() => finish('discard')}
            >
              不保存
            </button>
          )}
          <button type="button" className="save-query-cancel" disabled={saving} onClick={cancel}>
            取消
          </button>
          <button type="submit" className="save-query-submit" disabled={saving || !canSave}>
            {saving ? '正在保存…' : closing ? '保存并关闭' : '保存'}
          </button>
        </footer>
      </form>
    </div>,
    document.body
  )
}

export default function QuerySaveProvider({ children }) {
  const { request, ask, finish } = useDialogRequest(false)
  const { showToast } = useToast()
  const save = useCallback(
    async (id, closing = false) => {
      const state = useQueryTabsStore.getState()
      const index = state.queryTabs.findIndex((tab) => tab.id === id)
      const tab = state.queryTabs[index]
      if (!tab || tab.context.isProcessList) return false
      const sql = state.sqlById[id] ?? ''
      if (!closing && !sql.trim()) {
        showToast('info', '请输入 SQL 语句')
        return false
      }
      return ask({ tab, sql, closing, label: tab.context.title || '查询 ' + (index + 1) })
    },
    [ask, showToast]
  )
  const closeDialog = useQueryWindowClose(save, showToast)
  return (
    <QuerySaveContext.Provider value={save}>
      {closeDialog}
      {children}
      {request && <QuerySaveDialog key={request.tab.id} request={request} finish={finish} />}
    </QuerySaveContext.Provider>
  )
}
