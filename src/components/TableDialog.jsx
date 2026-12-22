import { useCommands } from './layout/commands'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Database,
  Table,
  Key,
  Link,
  SlidersHorizontal,
  BracketsCurly,
  ArrowCounterClockwise,
  ArrowClockwise,
  ArrowsClockwise,
  FloppyDisk
} from '@phosphor-icons/react'
import { backend, isMock } from '@/services/backend'
import { newDesign, issues, changes, same, primary } from '../shared/table-design'
import { useSaveShortcut } from '../hooks/useSaveShortcut'
import { useDialogRequest } from '../hooks/useDialogRequest'
import { useTableDesignerTabsStore } from '../stores/tabs/useTableDesignerTabs'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useToast } from '../contexts/ToastContext'
import { useConfirmDialog } from './ConfirmDialog'
import Fields from './designer/Fields'
import { Objects, Options } from './designer/Objects'
import { Preview, Review } from './designer/Review'

const panels = [
  ['fields', '字段', Table],
  ['indexes', '索引', Key],
  ['foreignKeys', '外键', Link],
  ['options', '表选项', SlidersHorizontal],
  ['sql', '变更与 SQL', BracketsCurly]
]
const start = (d) => ({ past: [], present: d, future: [] })
function dataPending(connectionId, databaseName, table) {
  if (!table) return false
  const state = useTableDataTabsStore.getState()
  return state.tableDataTabs.some(
    (t) =>
      t.connection.id === connectionId &&
      t.database.name === databaseName &&
      t.table.name === table.name &&
      t.table.schemaName === table.schemaName &&
      state.dirtyDataTabIds.has(t.id)
  )
}
export default function TableDialog({ id, active, connection, database, table, onSaved, focusField, schemaName }) {
  const { showToast } = useToast()
  const { confirm, confirmDialog } = useConfirmDialog()
  const { ask, request, finish } = useDialogRequest(false)
  const live = useConnectionStore((s) => s.connections.find((c) => c.id === connection.id))
  const { engine, environment, name } = live || connection
  const production = environment === 'production'
  const schema = table?.schemaName ?? schemaName
  const [initial] = useState(() => newDesign(engine))
  const [info, setInfo] = useState({})
  const [history, setHistory] = useState(() => start(initial))
  const { past, present: d, future } = history
  const base = info.design
  const [tab, setTab] = useState('fields')
  const [reviewedNames, setReviewedNames] = useState(() => new Set())
  function reviewName(id) {
    setReviewedNames((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  }
  const [focus, setFocus] = useState(null)
  const [loading, setLoading] = useState(!!table)
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)
  const lock = useRef(false)
  const lastFocus = useRef(null)
  const tableInput = useRef()
  const savedName = useRef(null)
  const saveRef = useRef()
  const dirty = !same(d, base || initial)
  const ready = !loading && !failure
  const input = useMemo(
    () => ({
      draft: d,
      connectionId: connection.id,
      databaseName: database.name,
      schemaName: schema,
      currentTableName: base?.tableName,
      version: info.version
    }),
    [d, connection.id, database.name, schema, base, info.version]
  )
  const problems = useMemo(() => issues(d, engine, base), [d, engine, base])
  // 新建时先留出填写时间，保存和 SQL 预览始终使用完整校验结果。
  const shownProblems = problems.filter((p) => {
    if (focus?.creating && focus.id === p.id && !reviewedNames.has(p.id)) return false
    if (p.tab === 'options' && !d.tableName.trim()) return reviewedNames.has('table')
    if (p.tab === 'fields' && p.id && !d.columns.find((c) => c._id === p.id)?.name.trim())
      return reviewedNames.has(p.id)
    return true
  })
  const nameError = shownProblems.find(p => p.field === 'tableName')?.text
  const list = useMemo(() => (dirty ? changes(base, d) : []), [base, d, dirty])
  const currentDb = live?.databases?.find((t) => t.name === database.name) || database
  const tables = schema ? currentDb.schemas?.find(s => s.name === schema)?.tables ?? [] : currentDb.tables ?? []
  const context = [name, database.name, schema, base?.tableName || '新建数据表'].filter(Boolean).join(' / ')
  const busy = saving || loading
  function jump(key, id, creating = false) {
    setTab(key)
    setFocus({ id, creating })
    if (key === 'options' && !id && !d.tableName.trim()) tableInput.current?.focus()
  }
  function install(result) {
    setInfo(result)
    setHistory(start(result.design))
    setReviewedNames(new Set())
    setFailure('')
    setFocus(null)
  }
  useEffect(() => {
    if (!table?.name) return
    if (savedName.current === table.name) {
      savedName.current = null
      return
    }
    let stale = false
    setLoading(true)
    setFailure('')
    backend.tables.getDesign(connection.id, database.name, table.name, schema).then((result) => {
      if (stale) return
      if (result.success) install(result)
      else setFailure(result.message || '表结构加载失败')
      setLoading(false)
    })
    return () => {
      stale = true
    }
  }, [table?.name, connection.id, database.name, schema, retry])
  useEffect(() => {
    if (!focusField?.name || loading || !active || lastFocus.current === focusField) return
    lastFocus.current = focusField
    const col = d.columns.find((c) => c.name === focusField.name)
    if (col) jump('fields', col._id)
  }, [focusField, loading, active])
  useLayoutEffect(() => {
    if (!ready) return
    useTableDesignerTabsStore.getState().setTabDirty(id, dirty, dirty ? () => saveRef.current() : null)
  }, [id, dirty, ready])
  function change(patch) {
    if (lock.current || !ready) return
    const next = { ...d, ...patch }
    if (!same(next, d)) setHistory({ past: [...past.slice(-79), d], present: next, future: [] })
  }
  function rename(tableName) {
    change({
      tableName,
      foreignKeys: d.foreignKeys.map((f) =>
        f.referencedTable && f.referencedTable === d.tableName ? { ...f, referencedTable: tableName } : f
      )
    })
  }
  function undo() {
    if (!past.length || busy) return
    setHistory({ past: past.slice(0, -1), present: past.at(-1), future: [d, ...future] })
  }
  function redo() {
    if (!future.length || busy) return
    setHistory({ past: [...past, d], present: future[0], future: future.slice(1) })
  }
  async function reload() {
    if (
      dirty &&
      !(await confirm({
        title: '放弃当前结构修改？',
        message: context,
        detail: '重新加载会清除本页未保存的修改和撤销记录。',
        confirmLabel: '放弃并重新加载'
      }))
    )
      return
    setHistory(start(base || initial))
    setReviewedNames(new Set())
    jump('fields')
    if (table) setRetry((v) => v + 1)
  }
  function addIndex(c, unique = false) {
    const index = {
      _id: crypto.randomUUID(),
      name: c ? (unique ? 'uk_' : 'idx_') + d.tableName + '_' + c.name : '',
      type: unique ? 'UNIQUE' : 'INDEX',
      autoName: true,
      columns: c ? [c._id] : [],
      desc: []
    }
    change({ indexes: [...d.indexes, index] })
    jump('indexes', index._id, true)
  }
  function addFK(c) {
    const item = {
      _id: crypto.randomUUID(),
      name: 'fk_' + d.tableName + '_' + (c?.name || d.foreignKeys.length + 1),
      columns: [c?._id || ''],
      referencedTable: '',
      referencedColumns: [''],
      onDelete: 'RESTRICT',
      onUpdate: 'RESTRICT'
    }
    change({ foreignKeys: [...d.foreignKeys, item] })
    jump('foreignKeys', item._id, true)
  }
  async function save() {
    if (!ready || lock.current || !dirty) return false
    if (!live?.open) {
      showToast('error', '请先重新连接，再保存表结构')
      return false
    }
    if (problems.length) {
      setReviewedNames(new Set(['table', ...d.columns.map((c) => c._id)]))
      const p = problems[0]
      jump(p.tab, p.id)
      showToast('error', p.text)
      return false
    }
    const pending = () => dataPending(connection.id, database.name, table)
    if (pending()) {
      showToast('error', '该表还有未保存的数据，请先保存或撤销数据修改')
      return false
    }
    lock.current = true
    setSaving(true)
    try {
      const plan = await backend.tables.planDesign(input)
      if (!plan.success) throw Error(plan.message)
      const approved = await ask({
        ...plan,
        context,
        production,
        name: d.tableName,
        create: !base,
        risk: list.some((c) => c.risk),
        list
      })
      if (!approved) return false
      if (pending()) throw Error('表数据已编辑，请先处理待保存记录')
      const result = await backend.tables.applyDesign({ ...input, sql: plan.sql, acknowledged: production })
      if (!result.success) throw Error(result.message)
      if (table?.name !== d.tableName) savedName.current = d.tableName
      install(result)
      useTableDesignerTabsStore.getState().setTabDirty(id, false)
      jump('fields')
      try {
        await onSaved(d.tableName)
      } catch {
        showToast('error', '表结构已保存，刷新连接信息失败，请手动刷新')
        return true
      }
      showToast('success', base ? '表结构已保存' : '已创建数据表 ' + d.tableName)
      return true
    } catch (e) {
      showToast('error', e.message)
      setTab('sql')
      return false
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  saveRef.current = save
  useSaveShortcut(active, save)
  useCommands(active, {save, undo, redo, refresh:()=>!busy&&reload()})
  const counts = {
    fields: d.columns.length,
    indexes: d.indexes.length,
    foreignKeys: d.foreignKeys.length,
    sql: list.length
  }
  const props = {
    d,
    base,
    info,
    engine,
    change,
    rename,
    confirm,
    notify: showToast,
    focus,
    jump,
    problems,
    addIndex,
    addFK
  }
  return (
    <section
      className={'table-designer nx-q nd' + (active ? ' active' : '')}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !active || busy) return
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault()
          if (e.shiftKey) redo()
          else undo()
        }
      }}
    >
      <header className="nd-bar nd-head">
        <div className="nd-source" title={context}>
          <span className="nd-db-icon">
            <Database weight="duotone" />
          </span>
          <div>
            <strong>{[name, database.name, schema].filter(Boolean).join(' / ')}</strong>
            <small>
              {engine}
              {isMock && ' · 模拟'}
              {production && <b className="nd-error"> · 生产环境</b>}
            </small>
          </div>
        </div>
        {ready && (
          <div className="nd-identity">
            <label>
              表名
              <input
                autoFocus={!base && active}
                ref={tableInput}
                spellCheck={false}
                disabled={saving}
                aria-invalid={!!nameError}
                title={nameError}
                placeholder="请输入表名"
                value={d.tableName}
                onChange={(e) => rename(e.target.value)}
                onBlur={() => {
                  if (!d.tableName.trim()) reviewName('table')
                }}
              />
            </label>
            <label>
              注释
              <input
                disabled={saving}
                placeholder="添加表注释"
                value={d.tableComment}
                onChange={(e) => change({ tableComment: e.target.value })}
              />
            </label>
          </div>
        )}
        <div className="nd-actions">
          <button title="撤销" disabled={busy || !past.length} onClick={undo}>
            <ArrowCounterClockwise />
            <span>撤销</span>
          </button>
          <button title="重做" disabled={busy || !future.length} onClick={redo}>
            <ArrowClockwise />
            <span>重做</span>
          </button>
          <button title="重新加载" disabled={busy} onClick={reload}>
            <ArrowsClockwise />
          </button>
          <span className="nd-divider" />
          <button className="nq-primary" disabled={busy || !dirty || !!failure || !live?.open} onClick={save}>
            <FloppyDisk />
            {saving ? '正在处理…' : table ? '保存修改' : '创建表'}
          </button>
        </div>
      </header>
      {loading ? (
        <p className="nd-muted">正在加载表结构…</p>
      ) : failure ? (
        <div className="nd-tools">
          <span className="nd-error">{failure}</span>
          <button onClick={reload}>重新读取</button>
        </div>
      ) : (
        <>
          <fieldset disabled={saving}>
            <nav className="nd-tabs">
              {panels.map(([key, label, Icon]) => (
                <button key={key} aria-pressed={tab === key} onClick={() => jump(key)}>
                  <Icon />
                  {label}
                  {counts[key] > 0 && <span>{counts[key]}</span>}
                </button>
              ))}
            </nav>
            {!live?.open && <div className="nd-warning">连接已断开，重新连接后才可保存。</div>}
            {info.unsupported && (
              <div className="nd-warning">
                {info.unsupported}
                {isMock && '，模拟库无法安全重建此表。'}
              </div>
            )}
            {tab === 'fields' && <Fields {...props} problems={shownProblems} reviewName={reviewName} />}
            {['indexes', 'foreignKeys'].includes(tab) && (
              <Objects
                key={tab}
                {...props}
                tab={tab}
                problems={shownProblems}
                reviewName={reviewName}
                tables={tables.filter((t) => t.name !== base?.tableName)}
              />
            )}
            {tab === 'options' && <Options {...props} nameError={nameError} reviewName={reviewName} />}
            {tab === 'sql' && <Preview {...props} input={input} list={list} />}
          </fieldset>
          <footer className="nd-bar">
            <span>{d.columns.length} 个字段</span>
            <span>
              主键 ·{' '}
              {primary(d)
                .map((c) => c.name)
                .join('、') || '未设置'}
            </span>
            {dirty && !!shownProblems.length && (
              <button
                className="nd-error"
                title={shownProblems[0].text}
                onClick={() => jump(shownProblems[0].tab, shownProblems[0].id)}
              >
                {shownProblems.length} 个问题 · {shownProblems[0].text}
              </button>
            )}
            <span className="nq-spacer" />
            <button disabled={busy} onClick={() => jump('sql')}>
              {dirty ? list.length + ' 项变更 · 查看明细' : base ? '已保存 · 查看定义' : '填写表名开始建表'}
            </button>
          </footer>
        </>
      )}
      {confirmDialog}
      {request && <Review request={request} finish={finish} />}
    </section>
  )
}
