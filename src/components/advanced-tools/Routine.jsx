import ToolProgress from './ToolProgress'
import { useEffect, useRef, useState } from 'react'
import { FloppyDisk, Play, Plus, Trash, SidebarSimple } from '@phosphor-icons/react'
import { useTabStore, useConnectionStore } from '../../stores'
import { backend } from '@/services/backend'
import { quoteIdentifier } from '@/shared/engine-capabilities'
import { parseScript } from '@/shared/query-script'
import { useSaveShortcut } from '../../hooks/useSaveShortcut'
import { useCommands } from '../layout/commands'
import { useSqlFormatter } from '../query/hooks/useSqlFormatter'
import { useConfirmDialog } from '../ConfirmDialog'
import SqlEditor from '../SqlEditor'
import { DatabaseFields, useToolDatabase, ToolError, ToolSearch } from './ToolControls'
import { useList, locationOf, locationName } from './jobs'

export default function Routine(tools) {
  const [sidebar, toggleSidebar] = useState(true)
  const [search, setSearch] = useState('')
  const [sql, setSql] = useState(tools.initialRoutineSql || '')
  const [name, rename] = useState(tools.objectName || '')
  const [type, choose] = useState(tools.objectType || 'procedure')
  const [object, setObject] = useState(null)
  const [base, setBase] = useState(sql)
  const [view, select] = useState('definition')
  const [args, params] = useState([])
  const [values, setValues] = useState({})
  const [error, fail] = useState('')
  const [message, info] = useState('')
  const [result, show] = useState([])
  const [busy, run] = useState('')
  const [activity, setActivity] = useState('')
  const [revision, history] = useState(null)
  const [line, cursor] = useState({ line: 1, column: 1 })
  const [rows, page] = useState(0)
  const [index, tab] = useState(0)
  const editor = useRef()
  const db = useToolDatabase(tools, {
    initial: tools.initialSource,
    withTables: true,
    onChange: () => {
      setSearch('')
      reset()
    }
  })
  const loc = locationOf(db)
  const pg = ['PostgreSQL', '人大金仓'].includes(db.engine)
  const scope = JSON.stringify([loc.connectionId, loc.databaseName, loc.schemaName])
  const versions = useList('version', scope)
  const { confirm, confirmDialog } = useConfirmDialog()
  const { formatSql } = useSqlFormatter(sql, setSql, db.engine, editor, fail)
  const [overload, pickOverload] = useState(null)
  const [savedParams, setSavedParams] = useState(
    JSON.stringify([tools.objectName || '', tools.objectType || 'procedure', []])
  )
  const signature = JSON.stringify([name, type, args])
  const dirty = sql !== base || signature !== savedParams
  const loaded = (db.database?.schemas || []).find((s) => s.name === db.schemaName) || db.database
  const list = ['procedure', 'function'].flatMap((k) =>
    (loaded?.[k + 's'] || []).map((n) => ({ name: n, type: k }))
  )
  const matches = list.filter((t) => t.name.toLowerCase().includes(search.trim().toLowerCase()))
  const qualified = (n) =>
    [pg ? db.schemaName : null, n]
      .filter(Boolean)
      .map((v) => quoteIdentifier(db.engine, v))
      .join('.')
  function reset() {
    history(null)
    pickOverload(null)
    choose('procedure')
    setSavedParams(JSON.stringify(['', 'procedure', []]))
    tab(0)
    page(0)
    setSql('')
    setBase('')
    rename('')
    setObject(null)
    params([])
    setValues({})
    fail('')
    info('')
    show([])
    select('definition')
  }
  useEffect(() => {
    useTabStore.getState().updateTool(tools.id, { dirty, busy: !!busy })
  }, [dirty, busy, tools.id])
  async function task(fn, message) {
    if (busy) return
    if (message) {
      run('loading')
      setActivity(message)
    }
    fail('')
    info('')
    try {
      await fn()
    } catch (e) {
      fail(e.message || '操作失败')
    } finally {
      if (message) {
        run('')
        setActivity('')
      }
    }
  }
  async function save(content = sql, title = '本地草稿') {
    if ((!content.trim() && !name.trim() && !args.length) || !db.ready) throw Error('请选择数据库并输入定义')
    await backend.tools.store('version', {
      id: crypto.randomUUID(),
      scope,
      sql: content,
      args,
      started: Date.now(),
      name,
      type,
      title
    })
    versions.refresh()
    if (content === sql && title !== '变更前版本') {
      setBase(content)
      setSavedParams(signature)
    }
    info(title + '已保存')
  }
  const saveLocal = () => task(() => save(), '保存本地草稿')
  useSaveShortcut(tools.active, saveLocal)
  useCommands(tools.active, {
    save: saveLocal,
    saveTool: saveLocal,
    format: formatSql,
    find: () => editor.current?.openSearch(),
    stop: () => busy && busy !== 'loading' && backend.queries.cancel(busy)
  })
  const discard = async () =>
    !dirty || (await confirm({ title: '未保存的定义', message: '放弃本地修改并继续？', confirmLabel: '继续' }))
  async function read(n, t, specific) {
    if (!(await discard())) return
    await task(async () => {
      const data = await backend.tools.routine({ ...loc, objectName: n, type: t, specific })
      if (data.overloads) {
        pickOverload({ name: n, type: t, items: data.overloads })
        return
      }
      reset()
      rename(n)
      choose(t)
      setSql(data.definition)
      setBase(data.definition)
      setObject({ ...data, name: n, type: t })
      const next = data.parameters.map(([name, mode, type]) => ({ name, mode, type }))
      params(next)
      setSavedParams(JSON.stringify([n, t, next]))
    }, '读取定义 · ' + n)
  }
  const opened = useRef(false)
  useEffect(() => {
    if (!opened.current && db.ready && tools.objectName) {
      opened.current = true
      void read(tools.objectName, tools.objectType)
    }
  }, [db.ready])
  async function template() {
    if (!name.trim()) throw Error('请输入对象名称')
    if (
      sql &&
      !(await confirm({
        title: '生成定义',
        message: '使用参数生成新模板，会替换当前编辑内容。',
        confirmLabel: '生成'
      }))
    )
      return
    const signature = args
      .map((p) => {
        if (!p.name || !/^\w+(?:\s+\w+)*(?:\(\d+(?:,\s*\d+)?\))?$/.test(p.type))
          throw Error('请填写参数名称和有效类型')
        return (
          (type === 'procedure' || pg ? p.mode + ' ' : '') + quoteIdentifier(db.engine, p.name) + ' ' + p.type
        )
      })
      .join(', ')
    const fn = type === 'function'
    const head =
      (pg ? 'CREATE OR REPLACE ' : 'CREATE ') +
      type.toUpperCase() +
      ' ' +
      qualified(name) +
      '(' +
      signature +
      ')' +
      (fn ? ' RETURNS INTEGER' : '')
    const body = fn ? 'RETURN 1;' : pg ? 'NULL;' : 'SELECT 1;'
    setSql(
      head + (pg ? '\nLANGUAGE plpgsql AS $$' : '') + '\nBEGIN\n  ' + body + '\nEND' + (pg ? ';\n$$;' : ';')
    )
    select('definition')
  }
  async function execute(action) {
    if (!db.ready || busy) return
    const call = action === 'call'
    const drop = action === 'drop'
    if ((call || drop) && !object) return
    if (call && view !== 'parameters' && object.parameters.some(([, mode]) => mode !== 'OUT')) {
      select('parameters')
      info('请核对调用参数，未填写的参数将传入 NULL，再次点击调用以继续。')
      return
    }
    const statement = call
      ? object.call
      : drop
        ? 'DROP ' +
          object.type.toUpperCase() +
          ' ' +
          qualified(object.name) +
          (pg ? '(' + object.identity + ')' : '')
        : sql.trim()
    if (
      !call &&
      !drop &&
      !/^create\s+(?:or\s+replace\s+)?(?:definer\s*=\s*\S+\s+)?(?:function|procedure)\s+/i.test(statement)
    )
      throw Error('请提交单条完整的过程或函数定义')
    const title = call ? '调用已发布的对象' : drop ? '删除数据库对象' : '发布到数据库'
    if (
      !(await confirm({
        title,
        message:
          locationName(db) + ' · ' + (call ? '执行数据库中已有定义，调用可能写入数据' : '确认本次结构变更？'),
        detail: statement,
        confirmLabel: title
      }))
    )
      return
    const id = crypto.randomUUID()
    run('loading')
    setActivity('核对数据库定义')
    show([])
    tab(0)
    page(0)
    try {
      if (object && !call) {
        const fresh = await backend.tools.routine({
          ...loc,
          objectName: object.name,
          type: object.type,
          specific: object.specific
        })
        if (fresh.definition !== object.definition) throw Error('数据库定义已变化，请重新读取')
        await save(object.definition, '变更前版本')
      }
      const parts = call
        ? parseScript(statement, db.engine)
        : [{ sql: statement, code: statement, kind: drop ? 'DROP' : 'CREATE', write: true, parameters: [] }]
      if (pg && loc.schemaName)
        parts.unshift({ sql: 'SET search_path TO ' + quoteIdentifier(db.engine, loc.schemaName), kind: 'SET' })
      run(id)
      setActivity(title)
      const res = await backend.queries.run({
        id: loc.connectionId,
        database: loc.databaseName,
        session: tools.id,
        jobId: id,
        parts,
        params: Object.fromEntries(
          (object?.parameters || []).map((_, n) => [':arg' + (n + 1), values[n + 1] ?? null])
        ),
        source: statement,
        policy: 'stop'
      })
      run('loading')
      setActivity('整理执行结果')
      const sets = res.statementResults
        .flatMap((p) => [p, ...(p.outputs || [])])
        .filter((p) => p.columns?.length)
      show(sets)
      if (!res.success)
        throw Error(res.statementResults.find((s) => s.status === 'failed')?.message || res.message)
      info(title + '成功 · ' + res.durationMs + ' 毫秒')
      if (!call) {
        if (!drop) await save(statement, '已发布')
        setObject(null)
        await useConnectionStore.getState().actions.refreshDatabase(loc.connectionId, loc.databaseName)
      }
    } finally {
      run('')
      setActivity('')
    }
  }
  useEffect(
    () => () => {
      void backend.queries.releaseSession(tools.id)
    },
    [tools.id]
  )
  const cursors = useRef([])
  useEffect(() => {
    const ids = result.map((r) => r.cursorId).filter(Boolean)
    for (const id of cursors.current) if (!ids.includes(id)) void backend.queries.closeCursor(id)
    cursors.current = ids
  }, [result])
  useEffect(
    () => () => {
      for (const id of cursors.current) void backend.queries.closeCursor(id)
    },
    []
  )
  const set = result[index]
  async function more() {
    const r = await backend.queries.fetchMore(loc.connectionId, loc.databaseName, set.cursorId)
    if (!r.success) throw Error(r.message)
    if (rows + 100 >= set.rows.length && r.rows.length) page(Math.floor(set.rows.length / 100) * 100)
    show(result.map((s, n) => (n === index ? { ...s, rows: [...s.rows, ...r.rows], cursorId: r.cursorId } : s)))
  }
  return (
    <div className="wb-page wb-studio">
      {confirmDialog}
      <ToolProgress
        db={db}
        pending={activity}
        waiting={versions.loading && '读取历史版本'}
        onStop={busy && busy !== 'loading' ? () => backend.queries.cancel(busy) : undefined}
      />
      <div className="wb-line wb-dbs">
        <DatabaseFields db={db} disabled={!!busy || (dirty && db.ready)} />
        <button
          onClick={async () => {
            if (await discard()) reset()
          }}
          disabled={!!busy}
        >
          <Plus />
          新建
        </button>
        <button
          disabled={(!sql.trim() && !name.trim() && !args.length) || !db.ready || !!busy}
          onClick={saveLocal}
        >
          <FloppyDisk />
          存草稿
        </button>
        {pg && (
          <button
            disabled={!!busy || !sql || !db.ready}
            onClick={() =>
              task(
                async () => info((await backend.tools.routine({ ...loc, op: 'validate', sql })).message),
                '正在校验定义'
              )
            }
          >
            校验定义
          </button>
        )}
        <button
          className="wb-primary"
          disabled={!!busy || !sql.trim() || !db.ready}
          onClick={() => task(() => execute('publish'))}
        >
          发布到数据库
        </button>
      </div>
      <ToolError>{db.error || error || versions.error}</ToolError>
      {message && <span>{message}</span>}
      {overload && (
        <div className="wb-line">
          <select
            aria-label="选择重载签名"
            value=""
            onChange={(e) => read(overload.name, overload.type, e.target.value)}
          >
            <option disabled value="">
              请选择 {overload.name} 的参数签名
            </option>
            {overload.items.map(([oid, label, key]) => (
              <option key={oid} value={key}>
                {overload.name}({label})
              </option>
            ))}
          </select>
          <button onClick={() => pickOverload(null)}>取消</button>
        </div>
      )}
      <div className="wb-routine wb-fill" data-sidebar={sidebar}>
        {sidebar && (
          <aside>
            <div className="studio-title">
              <strong>过程与函数</strong>
              <small>{matches.length}</small>
            </div>
            <ToolSearch value={search} onChange={setSearch} placeholder="搜索过程或函数" />
            <div className="studio-list">
              {!matches.length && (
                <small>
                  {!db.ready ? '请先选择数据库' : list.length ? '没有匹配的对象' : '当前库暂无可见过程或函数'}
                </small>
              )}
              {Array.from(new Map(matches.map((t) => [t.type + t.name, t])).values()).map((t) => (
                <div
                  className="studio-row"
                  key={t.type + t.name}
                  data-active={object?.name === t.name && object?.type === t.type}
                >
                  <button title={t.name} disabled={!!busy} onClick={() => read(t.name, t.type)}>
                    <small>{t.type === 'function' ? '函数' : '过程'}</small>
                    <span>{t.name}</span>
                  </button>
                </div>
              ))}
            </div>
          </aside>
        )}
        <div className="wb-stack routine-main">
          <div className="wb-line routine-tabs">
            <button
              aria-label="过程与函数列表"
              title="过程与函数列表"
              aria-pressed={sidebar}
              onClick={() => toggleSidebar(!sidebar)}
            >
              <SidebarSimple />
            </button>
            {Object.entries({
              definition: '定义',
              parameters: '参数',
              grants: '权限',
              versions: '本地版本'
            }).map(([k, v]) => (
              <button aria-pressed={k === view} onClick={() => select(k)} key={k}>
                {v}
              </button>
            ))}
            {object && (
              <>
                <button className="wb-end" disabled={!!busy} onClick={() => task(() => execute('call'))}>
                  <Play />
                  调用
                </button>
                <button title="删除已发布的对象" disabled={!!busy} onClick={() => task(() => execute('drop'))}>
                  <Trash />
                </button>
              </>
            )}
          </div>
          {view === 'definition' && (
            <>
              <div className="wb-line routine-name">
                <strong title={name}>{name || (type === 'function' ? '新建函数' : '新建存储过程')}</strong>
                {dirty && <small>未保存</small>}
                <button className="wb-end" disabled={!!busy} onClick={formatSql}>
                  格式化
                </button>
              </div>
              <div className="nx-routine wb-code" inert={!!busy || !db.ready}>
                <div className="nx-routine-editor">
                  <SqlEditor
                    ref={editor}
                    value={sql}
                    onChange={setSql}
                    dialect={db.engine}
                    onFormatSql={formatSql}
                    onCursorChange={cursor}
                    onRunQuery={() => task(() => execute('publish'))}
                    placeholder={db.ready ? '在参数页生成模板，或输入完整的 CREATE 定义' : '请先选择数据库'}
                  />
                </div>
              </div>
              <div className="routine-status">
                {' '}
                <small>
                  第 {line.line} 行，第 {line.column} 列 ·{' '}
                  {pg ? '校验在事务中执行后回滚' : '发布时编译，已有同名对象不会自动删除'}
                </small>
              </div>
            </>
          )}
          {view === 'parameters' && (
            <fieldset disabled={!!busy || !db.ready} className="wb-stack wb-scroll">
              <div className="wb-line">
                <select value={type} onChange={(e) => choose(e.target.value)}>
                  <option value="procedure">存储过程</option>
                  <option value="function">函数</option>
                </select>
                <input value={name} onChange={(e) => rename(e.target.value)} placeholder="对象名称" />
                <button onClick={() => params([...args, { mode: 'IN', name: '', type: 'INTEGER' }])}>
                  添加参数
                </button>
                <button onClick={() => task(template)}>生成模板</button>
              </div>
              {args.map((p, n) => (
                <div key={n} className="wb-line">
                  <select
                    value={p.mode}
                    onChange={(e) => params(args.map((v, k) => (n === k ? { ...v, mode: e.target.value } : v)))}
                  >
                    {['IN', 'OUT', 'INOUT'].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                  {['name', 'type'].map((k) => (
                    <input
                      key={k}
                      placeholder={k === 'name' ? '参数名称' : '类型'}
                      value={p[k] || ''}
                      onChange={(e) =>
                        params(args.map((v, j) => (j === n ? { ...v, [k]: e.target.value } : v)))
                      }
                    />
                  ))}
                  <button onClick={() => params(args.filter((_, k) => k !== n))}>移除</button>
                </div>
              ))}
              {object && (
                <>
                  <strong>调用参数 · {object.name}</strong>
                  {object.parameters.map(
                    ([k, m, t], n) =>
                      m !== 'OUT' && (
                        <label key={n}>
                          {k} · {t}
                          <input
                            placeholder="未填写传 NULL"
                            value={values[n + 1] ?? ''}
                            onChange={(e) => setValues({ ...values, [n + 1]: e.target.value })}
                          />
                        </label>
                      )
                  )}
                </>
              )}
            </fieldset>
          )}
          {view === 'grants' && (
            <>
              {object && !pg && (
                <>
                  <strong>对象直接授权</strong>
                  <pre>
                    {object.direct?.map((r) => r.join(' · ')).join('\n') ?? '没有权限读取对象授权'}
                    {object.direct?.length === 0 && '暂无直接授权'}
                  </pre>
                  <strong>可见的全局及数据库级权限</strong>
                </>
              )}
              <pre>{object?.grants?.map((r) => r.join(' · ')).join('\n') || '请选择对象，或检查读取权限'}</pre>
            </>
          )}
          {view === 'versions' && (
            <div className="wb-scroll wb-fill">
              {!versions.rows.length && <small>暂无本地版本</small>}
              {versions.rows.map((v) => (
                <div key={v.id} className="wb-line">
                  <button onClick={() => history(v)}>
                    {v.name || '未命名'} · {v.title} · {new Date(v.started).toLocaleString('zh-CN')}
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={async () => {
                      if (await discard()) {
                        reset()
                        setSql(v.sql)
                        setBase(v.sql)
                        rename(v.name)
                        choose(v.type)
                        params(v.args || [])
                        setSavedParams(JSON.stringify([v.name, v.type, v.args || []]))
                        if (!v.sql) select('parameters')
                      }
                    }}
                  >
                    载入
                  </button>
                </div>
              ))}
              {revision && (
                <div className="wb-split">
                  <pre>{revision.sql}</pre>
                  <pre>{sql}</pre>
                </div>
              )}
            </div>
          )}
          {set && (
            <div className="wb-scroll wb-details">
              <div className="wb-line">
                {result.map((s, n) => (
                  <button
                    key={n}
                    aria-pressed={n === index}
                    onClick={() => {
                      tab(n)
                      page(0)
                    }}
                  >
                    结果 {n + 1}
                  </button>
                ))}
                <button disabled={!rows} onClick={() => page(Math.max(0, rows - 100))}>
                  上一页
                </button>
                <button disabled={rows + 100 >= set.rows.length} onClick={() => page(rows + 100)}>
                  下一页
                </button>
                {set.cursorId && (
                  <button disabled={!!busy} onClick={() => task(more, '加载下一批结果')}>
                    继续加载
                  </button>
                )}
              </div>
              <table>
                <thead>
                  <tr>
                    {set.columns.map((c, n) => (
                      <th key={n}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {set.rows.slice(rows, rows + 100).map((row, j) => (
                    <tr key={j}>
                      {row.map((v, k) => (
                        <td key={k}>{typeof v === 'string' ? v : JSON.stringify(v)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
