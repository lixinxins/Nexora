import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { backend, isMock } from '@/services/backend'
import { parseScript, currentPart } from '@/shared/query-script'
import { useToast } from '../../../contexts/ToastContext'
import { useQueryTabsStore } from '../../../stores/tabs/useQueryTabs'

const api = backend.queries
export const statusText = {
  success: '成功',
  failed: '失败',
  partial: '部分成功',
  skipped: '未执行',
  cancelled: '已取消',
  timeout: '超时',
  rolledback: '已回滚',
  unknown: '执行状态未知'
}
export function useQueryExecution({
  tabId,
  connectionId,
  databaseName,
  engine,
  sql,
  editorRef,
  confirm,
  ask,
  isProduction,
  guard,
  autoRun,
  onExecuted,
  active
}) {
  const { showToast } = useToast()
  const [result, setResult] = useState(null)
  const [sets, setSets] = useState([])
  const [selected, select] = useState('overview')
  const [policy, setPolicy] = useState('stop')
  useEffect(() => {
    // 切换驱动时清除上一个连接的事务批次策略。
    setPolicy('stop')
  }, [engine])
  const [panel, setPanel] = useState('hidden')
  const [job, setJob] = useState(null)
  const [tx, setTx] = useState(null)
  const [readOnly, setReadOnly] = useState(isProduction)
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(null)
  const lock = useRef(false)
  const live = useRef({ sql, active })
  live.current = { sql, active }
  const started = useRef(false)
  const lastParams = useRef({})
  const busy = !!job || !!loading
  const locked = !!tx || busy || pending
  const selectedSet = sets.find((s) => s.key === selected)
  const session = tabId
  const warn = (text) => showToast('error', text)
  const update = (key, patch) => setSets((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  const sessionKey = connectionId + '/' + databaseName
  const prevKey = useRef(sessionKey)
  useEffect(() => {
    if (prevKey.current === sessionKey) return
    prevKey.current = sessionKey
    lastParams.current = {}
    setReadOnly(isProduction)
    setTx(null)
    setPending(false)
    setResult(null)
    setSets([])
    setPanel('hidden')
    api.releaseSession(session)
  }, [sessionKey, session, isProduction])
  useEffect(() => {
    if (isProduction) setReadOnly(true)
  }, [isProduction])
  useEffect(() => () => api.releaseSession(session), [session])
  useLayoutEffect(() => {
    const reason = busy ? '有正在执行的任务' : pending ? '有待保存的结果修改' : tx ? '有未结束的事务' : ''
    useQueryTabsStore.getState().protectQuery(tabId, reason)
    return () => useQueryTabsStore.getState().protectQuery(tabId, '')
  }, [tabId, busy, pending, tx])
  function closeResults(keys) {
    if (pending || busy) return
    for (const item of sets) if (keys.includes(item.key) && item.cursorId) api.closeCursor(item.cursorId)
    setSets((list) => list.filter((item) => !keys.includes(item.key)))
    if (keys.includes(selected)) select('overview')
  }
  async function load(item, consume) {
    if (lock.current || !item.cursorId) {
      if (consume) throw Error('无法读取剩余结果')
      return
    }
    lock.current = true
    setLoading(item.cursorId)
    try {
      do {
        const res = await api.fetchMore(connectionId, item.database, item.cursorId)
        if (!res.success) {
          update(item.key, { cursorId: null, truncated: true })
          if (consume) throw Error(res.message)
          warn(res.message)
          return
        }
        if (!consume) {
          update(item.key, {
            rows: item.rows.concat(res.rows),
            truncated: !res.done,
            cursorId: res.done ? null : item.cursorId
          })
          return
        }
        await consume(res.rows)
        if (res.done) return
      } while (true)
    } finally {
      if (consume) {
        api.closeCursor(item.cursorId)
        update(item.key, { cursorId: null, truncated: true })
      }
      lock.current = false
      setLoading(null)
    }
  }
  function locate(item) {
    if (item.from < 0 || live.current.sql.slice(item.from, item.to).trim() !== item.sql)
      return warn('编辑器内容已变化，请查看原始 SQL。')
    setPanel('open')
    const start = item.from + (item.error?.offset ?? 0)
    editorRef.current?.locate(
      start,
      item.error?.token ? start + item.error.token.length : item.from + item.sql.length,
      item.error?.message
    )
  }
  async function control(action) {
    if (lock.current || pending) return
    lock.current = true
    try {
      if (
        action !== 'begin' &&
        !(await confirm({
          title: action === 'commit' ? '提交事务' : '回滚事务',
          message: '当前事务累计报告影响 ' + tx.changes + ' 行，确认继续？',
          confirmLabel: action === 'commit' ? '提交' : '回滚'
        }))
      )
        return
      setJob({ start: Date.now(), label: '正在处理事务' })
      const res =
        action === 'begin'
          ? await api.beginTransaction(connectionId, databaseName, session)
          : action === 'commit'
            ? await api.commitTransaction(session)
            : await api.rollbackTransaction(session)
      if ('transaction' in res) setTx(res.transaction)
      if (!res.success) return warn(res.message)
      if (action !== 'begin') {
        setSets((list) => list.map((s) => ({ ...s, editable: null, snapshot: true })))
        await onExecuted(connectionId, '', { refresh: true })
      }
      showToast(
        'success',
        { begin: isMock ? '已开启模拟事务' : '已开启事务', commit: '事务已提交', rollback: '事务已回滚' }[action]
      )
    } finally {
      setJob(null)
      lock.current = false
    }
  }
  function cancel() {
    if (loading) return api.closeCursor(loading)
    if (!job?.id) return
    setJob((j) => j && { ...j, label: '正在取消' })
    const id = job.id
    void Promise.resolve(api.cancel(id)).then((result) => {
      if (result?.success === false) {
        setJob((current) => (current?.id === id ? { ...current, label: '执行中' } : current))
        warn(result.message || '取消请求失败')
      }
    })
  }

  // Refresh a single read-only statement without replaying a mixed script or replacing sibling results.
  async function refresh(item) {
    if (lock.current || item.write || item.database !== databaseName || item.plan || item.kind !== 'SELECT')
      return false
    lock.current = true
    const jobId = crypto.randomUUID()
    try {
      setJob({ id: jobId, start: Date.now(), label: '刷新结果' })
      const parts = parseScript(item.sql, engine)
      if (parts.length !== 1 || parts[0].write) return false
      const response = await api.run({
        jobId,
        id: connectionId,
        database: databaseName,
        session,
        params: item.bindings,
        source: item.sql,
        parts,
        readOnly: true,
        policy: 'stop'
      })
      const next = response.statementResults[0]
      if (!response.success || !next.rows) {
        warn(response.message)
        return false
      }
      if (item.cursorId) api.closeCursor(item.cursorId)
      update(item.key, {
        ...next,
        index: item.index,
        from: item.from,
        to: item.to,
        editable: next.editable || null,
        snapshot: false,
        revision: jobId
      })
      return true
    } catch (err) {
      warn(err.message)
      return false
    } finally {
      lock.current = false
      setJob(null)
    }
  }
  async function run(options = {}) {
    if (lock.current) return
    if (!connectionId) return warn('请先选择数据库连接')
    if (pending && !options.edits) return warn('请先保存或撤销结果修改')
    const sel = editorRef.current?.selection()
    const pos = sel?.head ?? 0
    let text = options.text ?? sql
    let from = options.from ?? 0
    if (options.text == null && options.scope !== 'all') {
      const parts = parseScript(sql, engine)
      const part = currentPart(parts, pos)
      if (!part) return warn('没有可执行的语句')
      if (options.scope === 'after') from = part.from
      else if (options.scope === 'before') text = sql.slice(0, part.to)
      else if (sel && !sel.empty) {
        from = sel.from
        text = sql.slice(from, sel.to)
      } else {
        from = part.from
        text = part.sql
      }
      if (options.scope === 'after') text = sql.slice(from)
    }
    const parts = parseScript(text, engine).map((p) => ({
      ...p,
      from: p.from + from,
      to: p.to + from,
      line:
        from >= 0 && sql.slice(from + p.from, from + p.to).trim() === p.sql
          ? sql.slice(0, from + p.from).split('\n').length
          : null,
      ...(options.edits ? { expected: 1 } : {})
    }))
    if (!parts.length) return warn('没有可执行的语句')
    if (options.plan && (parts.length !== 1 || !/^(SELECT|UPDATE|DELETE|INSERT|REPLACE)$/.test(parts[0].kind)))
      return warn('请选择一条查询或写入语句查看预估计划')
    if (options.plan === 'profile' && (parts[0].kind !== 'SELECT' || parts[0].write))
      return warn('只读实测仅支持单条 SELECT')
    if (!options.plan && readOnly && parts.some((p) => p.write))
      return warn('当前为只读模式，请先确认是否允许写入')
    const risks = parts.flatMap((p, i) => {
      const reason = isProduction && p.write ? p.risk || '生产环境写入' : guard ? p.risk : ''
      return reason ? ['第 ' + (i + 1) + ' 条 · ' + reason + '\n' + p.sql] : []
    })
    lock.current = true
    try {
      if (
        options.plan === 'profile' &&
        !(await confirm({
          title: '实测查询',
          message: '将在当前数据库的只读快照上执行整条查询并统计耗时，可能需要较长时间。',
          detail: text,
          confirmLabel: '开始实测'
        }))
      )
        return
      if (
        !options.plan &&
        (risks.length || options.edits || (options.replay && parts.some((p) => p.write || p.control)))
      ) {
        const ok = await ask({
          type: 'risk',
          title: options.replay ? '确认重新执行' : '确认执行修改',
          text: options.preview || (risks.length ? risks.join('\n\n') : text),
          context: options.context || databaseName,
          strong: parts.some((p) => /^drop\s+database/i.test(p.code.trim()))
        })
        if (!ok) return
      }
      const parameters = [...new Set(parts.flatMap((p) => p.parameters))]
      let params = options.params || {}
      if (parameters.length && !options.params) {
        params = await ask({ type: 'params', title: '查询参数', parameters, previous: lastParams.current })
        if (!params) return
        lastParams.current = params
      }
      const jobId = crypto.randomUUID()
      setJob({ id: jobId, multiple: parts.length > 1, start: Date.now(), label: '执行中' })
      if (!options.edits) editorRef.current?.clearErrors()
      const res = await api.run(
        {
          jobId,
          id: connectionId,
          database: databaseName,
          session,
          params,
          source: text,
          parts,
          readOnly,
          plan: options.plan,
          policy: options.edits ? 'atomic' : options.plan ? 'stop' : policy
        },
        (progress) => setJob((j) => (j?.id === jobId ? { ...j, ...progress } : j))
      )
      setTx(res.transaction)
      if (options.edits) {
        if (!res.success) {
          warn(res.message)
          return false
        }
        if (!res.transaction) await onExecuted(connectionId, text, res)
        showToast('success', res.transaction ? '修改已写入当前事务' : '修改已保存')
        return true
      }
      const list = res.statementResults
        .flatMap((s) => [s, ...(s.outputs || []).map((out, i) => ({ ...s, ...out, output: i + 1 }))])
        .filter((s) => s.columns && s.rows)
        .map((s) => ({
          ...s,
          bindings: params,
          key: jobId + '/' + s.index + (s.output ? '-out' + s.output : ''),
          label: s.output ? '输出参数 ' + s.index + '.' + s.output : (s.plan ? '执行计划 ' : '结果 ') + s.index,
          editable:
            res.status === 'rolledback' ||
            parts.some((p) => p.kind === 'ROLLBACK') ||
            s.database !== res.currentDatabase
              ? null
              : s.editable
        }))
      const retained = sets.filter((s) => s.pinned).map((s) => ({ ...s, editable: null, snapshot: true }))
      for (const s of sets) if (!s.pinned && s.cursorId) api.closeCursor(s.cursorId)
      setSets([...retained, ...list])
      // Keep only metadata in the log so closing a result really releases the row buffers.
      setResult({
        ...res,
        statementResults: res.statementResults.map(({ rows, outputs, ...s }) => ({ ...s, returned: rows?.length }))
      })
      select(parts.length === 1 && list.length ? list[0].key : 'overview')
      setPanel('open')
      const error = res.statementResults.find((s) => s.error)
      if (
        error &&
        error.status === 'failed' &&
        live.current.active &&
        live.current.sql.slice(error.from, error.to).trim() === error.sql
      )
        locate(error)
      if (res.currentDatabase !== databaseName) {
        prevKey.current = connectionId + '/' + res.currentDatabase
        lastParams.current = {}
      }
      await onExecuted(connectionId, text, res)
    } catch (err) {
      warn('执行状态未知，请核对后再重试。' + err.message)
    } finally {
      lock.current = false
      setJob(null)
    }
  }
  useEffect(() => {
    if (autoRun && !started.current) {
      started.current = true
      void run({ scope: 'all' })
    }
  }, [autoRun])
  return {
    result,
    sets,
    selected,
    selectedSet,
    select,
    update,
    closeResults,
    job,
    busy,
    locked,
    pending,
    setPending,
    loading,
    run,
    control,
    cancel,
    load,
    refresh,
    locate,
    tx,
    policy,
    setPolicy,
    readOnly,
    setReadOnly,
    panel,
    setPanel
  }
}
