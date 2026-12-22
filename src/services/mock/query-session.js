import { getPreference } from '../../stores/usePreferences'
import { issueFor } from '../../shared/query-script'
import { methods } from './client'

const storage = methods('queries', ['publish'], ['snapshot', 'record', 'history'])
const sessions = new Map()
const jobs = new Map()
const cursors = new Map()
const fail = (message) => {
  throw new Error(message)
}
const view = (tx) =>
  tx ? { active: true, changes: tx.changes, count: tx.count, savepoints: tx.points.map((p) => p.name) } : null

async function begin(id, database, session) {
  if (!session || sessions.has(session)) fail('已有未结束的事务')
  const original = await storage.snapshot(id, database)
  const tx = { id, database, original, bytes: original, changes: 0, count: 0, points: [] }
  sessions.set(session, tx)
  return tx
}
async function publish(id, database, base, bytes) {
  const result = await storage.publish(id, database, base, bytes)
  if (!result.success) fail(result.message)
}
async function end(session, commit) {
  const tx = sessions.get(session)
  if (!tx) fail('没有进行中的事务')
  if (commit && tx.original !== tx.bytes) await publish(tx.id, tx.database, tx.original, tx.bytes)
  sessions.delete(session)
}
async function transactionControl(part, id, database, session) {
  const command = part.code.trim()
  const tx = sessions.get(session)
  if (/^(?:begin(?:\s+(?:immediate|exclusive|deferred))?(?:\s+transaction)?|start transaction)$/i.test(command)) {
    await begin(id, database, session)
    return '已开启独立模拟事务'
  }
  if (!tx) fail('请先开启事务')
  if (/^(commit|end|rollback)(?:\s+transaction)?$/i.test(command)) {
    const commit = part.kind !== 'ROLLBACK'
    await end(session, commit)
    return commit ? '已提交事务' : '已回滚事务'
  }
  const m = /^(savepoint|rollback\s+to|release)\s+(?:savepoint\s+)?(\w+)$/i.exec(command)
  if (!m) fail('暂不支持该事务语法')
  const name = m[2].toLowerCase()
  if (part.kind === 'SAVEPOINT') {
    tx.points.push({ name, bytes: tx.bytes, changes: tx.changes, count: tx.count })
    return '已建立保存点 ' + name
  }
  const index = tx.points.findLastIndex((p) => p.name === name)
  if (index < 0) fail('保存点不存在')
  if (part.kind === 'RELEASE') tx.points.splice(index)
  else {
    const point = tx.points[index]
    Object.assign(tx, { bytes: point.bytes, changes: point.changes, count: point.count })
    tx.points.splice(index + 1)
  }
  return part.kind === 'RELEASE' ? '已释放保存点' : '已回滚至保存点 ' + name
}

function askWorker(worker, payload, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      worker.terminate()
      reject(new Error(signal.reason))
    }
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    worker.onmessage = ({ data }) => {
      signal.removeEventListener('abort', stop)
      if (data.error) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.onerror = (e) => {
      signal.removeEventListener('abort', stop)
      reject(new Error(e.message || '模拟查询线程异常'))
    }
    worker.postMessage(payload)
  })
}
function closeCursor(key) {
  const c = cursors.get(key)
  if (!c) return
  cursors.delete(key)
  clearTimeout(c.timer)
  c.abort?.abort('读取已取消')
  c.worker.terminate()
}
function keep(key, cursor) {
  // Bound memory even if a tab is pinned indefinitely.
  while (cursors.size >= 12 && !cursors.has(key)) closeCursor(cursors.keys().next().value)
  cursor.timer = setTimeout(() => closeCursor(key), 300000)
  cursors.set(key, cursor)
}
async function more(id, database, key) {
  const c = cursors.get(key)
  if (!c || c.id !== id || c.database !== database) return { success: false, message: '游标已释放，请重新查询。' }
  if (c.abort) return { success: false, message: '正在获取下一批数据' }
  clearTimeout(c.timer)
  c.abort = new AbortController()
  const timer = setTimeout(() => c.abort?.abort('获取数据超时'), getPreference('queryTimeout') * 1000)
  try {
    const response = await askWorker(c.worker, { more: true }, c.abort.signal)
    c.abort = null
    if (response.done) closeCursor(key)
    else keep(key, c)
    return { success: true, ...response }
  } catch (err) {
    closeCursor(key)
    return { success: false, message: err.message }
  } finally {
    clearTimeout(timer)
  }
}

function translate(part, plan) {
  if (plan) return 'EXPLAIN QUERY PLAN ' + part.sql
  if (/^show\s+databases$/i.test(part.code.trim())) return 'PRAGMA database_list'
  const definition = /^show\s+create\s+table\s+(\w+)$/i.exec(part.code.trim())
  if (definition)
    return "SELECT name,sql FROM sqlite_master WHERE type='table' AND name='" + definition[1] + "' COLLATE NOCASE"
  if (/^show\s+tables$/i.test(part.code.trim()))
    return "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
  const match = /^(?:describe|desc|show\s+columns\s+from)\s+([\w]+)$/i.exec(part.code.trim())
  if (match) return 'PRAGMA table_info("' + match[1] + '")'
  const truncate = /^truncate\s+(?:table\s+)?(\w+)$/i.exec(part.code.trim())
  if (truncate) return 'DELETE FROM "' + truncate[1] + '"'
  return part.sql
}

async function statement(part, ctx, signal) {
  const { id, database, session, plan, params, readOnly, size } = ctx
  const tx = sessions.get(session)
  if (tx && (tx.id !== id || tx.database !== database)) fail('请先提交或回滚原数据库的事务。')
  if (!plan && part.control) return { message: await transactionControl(part, id, database, session) }
  if (!plan && part.kind === 'USE') {
    const target = /^use\s+["\x60]?([\w\u4e00-\u9fff]+)["\x60]?$/i.exec(part.sql)?.[1]
    if (tx || !target) fail('请在事务外指定有效数据库名')
    await storage.snapshot(id, target)
    ctx.database = target
    return { message: '已切换到 ' + target }
  }
  if (readOnly && part.write && !plan) fail('只读模式已阻止修改')
  if (/^(CALL|EXEC|EXECUTE)$/.test(part.kind)) {
    return {
      columns: ['模拟过程', '输出参数'],
      rows: [[part.sql, '未调用真实存储过程']],
      outputs: [
        {
          columns: ['参数', '模拟值'],
          rows: Object.entries(params).length ? Object.entries(params) : [['status', 'OK (模拟)']]
        }
      ],
      message: '模拟过程调用，仅演示输出',
      simulated: true
    }
  }
  if (/^(ATTACH|DETACH|VACUUM)$/.test(part.kind) || /\b(?:TEMPORARY|TEMP)\b/i.test(part.code))
    fail('快照模拟模式不支持该会话操作')
  const bytes = tx?.bytes ?? (await storage.snapshot(id, database))
  const worker = new Worker(new URL('./query-worker.js', import.meta.url), { type: 'module' })
  let cursorId
  try {
    const sql = translate(part, plan)
    const {
      bytes: next,
      done,
      ...result
    } = await askWorker(
      worker,
      {
        bytes,
        sql,
        size: plan ? 5000 : size,
        params,
        readOnly: readOnly || !!plan || !part.write,
        profile: plan === 'profile' ? part.sql : null
      },
      signal
    )
    if (signal.aborted) fail(signal.reason)
    if (part.expected != null && result.affectedRows !== part.expected)
      fail('记录已被其他操作修改或删除，已保留编辑内容。')
    if (next && !readOnly && !plan && part.write) {
      if (tx) {
        tx.bytes = next
        tx.changes += result.affectedRows || 0
        tx.count++
      } else await publish(id, database, bytes, next)
    }
    if (!done) {
      cursorId = crypto.randomUUID()
      keep(cursorId, { worker, id, database, session })
    }
    return {
      ...result,
      cursorId,
      truncated: !done,
      plan,
      message:
        plan === 'profile'
          ? '只读查询实测'
          : plan
            ? 'SQLite 预估执行计划'
            : result.affectedRows != null
              ? '影响 ' + result.affectedRows + ' 行'
              : result.rows
                ? '返回 ' + result.rows.length + (done ? '' : '+') + ' 行'
                : '执行成功'
    }
  } finally {
    if (!cursorId) worker.terminate()
  }
}

async function run(request, progress) {
  const { id, session, parts, policy, source, jobId } = request
  const ctx = { ...request, size: getPreference('sqlLimit'), params: request.params || {} }
  const abort = new AbortController()
  const { signal } = abort
  jobs.set(jobId, abort)
  const timer = setTimeout(() => abort.abort('执行超时'), getPreference('queryTimeout') * 1000)
  const start = Date.now()
  const items = parts.map((part, i) => ({ ...part, index: i + 1, status: 'skipped', message: '未执行' }))
  let txStart = 0
  let savepoints = []
  const rolled = (from, to) => {
    for (const s of items.slice(from, to))
      if (s.success && s.write) {
        s.status = 'rolledback'
        s.message += ' · 已回滚'
      }
  }
  let failure,
    rolledBack = false,
    committed = false
  const atomic = policy === 'atomic'
  const previous = sessions.get(session)
  const checkpoint = previous && { ...previous, points: previous.points.slice() }
  try {
    if (atomic) {
      if (parts.some((p) => p.control || p.kind === 'USE')) fail('事务批次中不能包含事务控制或切库语句')
      if (!previous) await begin(id, ctx.database, session)
    }
    for (const item of items) {
      const tick = Date.now()
      item.database = ctx.database
      try {
        if (signal.aborted) fail(signal.reason)
        progress?.({ index: item.index, total: items.length })
        const payload = await statement(item, ctx, signal)
        Object.assign(item, payload, { status: 'success', success: true })
        if (item.kind === 'BEGIN' || item.kind === 'START') {
          txStart = item.index
          savepoints = []
        }
        if (item.kind === 'SAVEPOINT')
          savepoints.push({ name: item.code.trim().split(/\s+/).at(-1).toLowerCase(), index: item.index })
        if (item.kind === 'ROLLBACK' || item.kind === 'RELEASE') {
          const name = item.code.trim().split(/\s+/).at(-1).toLowerCase()
          const index = savepoints.findLastIndex((p) => p.name === name)
          if (item.kind === 'ROLLBACK')
            rolled(sessions.has(session) && index >= 0 ? savepoints[index].index : txStart, item.index - 1)
          savepoints.splice(Math.max(0, index + (item.kind === 'ROLLBACK' ? 1 : 0)))
        }
      } catch (err) {
        item.status = signal.aborted ? (signal.reason === '执行超时' ? 'timeout' : 'cancelled') : 'failed'
        item.message = err.message
        item.error = issueFor(err.message)
        // SQLite often gives the offending token without its absolute position.
        const token = /(?:no such (?:table|column):\s*|near ")([\w.\u4e00-\u9fff]+)/i.exec(err.message)?.[1]
        const offset = token ? item.sql.indexOf(token) : -1
        if (offset >= 0 && offset === item.sql.lastIndexOf(token)) Object.assign(item.error, { token, offset })
        if (item.line) item.error.line = item.line + item.sql.slice(0, Math.max(0, offset)).split('\n').length - 1
        failure = err.message
        if (policy !== 'continue' || signal.aborted || item.control || item.kind === 'USE') break
      } finally {
        item.durationMs = Date.now() - tick
      }
    }
    if (atomic) {
      if (signal.aborted || failure) fail(failure || signal.reason)
      if (!previous) {
        await end(session, true)
        committed = true
      }
    }
  } catch (err) {
    failure = err.message
    if (atomic) {
      if (checkpoint) sessions.set(session, checkpoint)
      else sessions.delete(session)
      rolledBack = true
      rolled(0, items.length)
    }
  } finally {
    clearTimeout(timer)
    jobs.delete(jobId)
  }
  const successCount = items.filter((i) => i.status === 'success').length
  const errorCount = items.filter((i) => i.error).length
  const status = rolledBack
    ? 'rolledback'
    : !failure
      ? 'success'
      : items.find((i) => ['timeout', 'cancelled'].includes(i.status))?.status ||
        (successCount ? 'partial' : 'failed')
  const summary = {
    jobId,
    success: !failure,
    status,
    source,
    statementResults: items,
    message: failure || (committed ? '批次已提交' : '执行成功'),
    successCount,
    errorCount,
    queryCount: items.length,
    startTime: new Date(start).toISOString(),
    durationMs: Date.now() - start,
    currentDatabase: ctx.database,
    transaction: view(sessions.get(session))
  }
  void storage.record(id, request.database, source, summary.success, getPreference('historyDays')).catch(() => {})
  return summary
}

async function control(session, fn) {
  try {
    await fn()
    return { success: true, transaction: view(sessions.get(session)) }
  } catch (error) {
    return { success: false, message: error.message, transaction: view(sessions.get(session)) }
  }
}
export const querySession = {
  run,
  history: (id, options) => storage.history(id, getPreference('historyDays'), options),
  cancel: (jobId) => jobs.get(jobId)?.abort('已取消执行'),
  fetchMore: more,
  closeCursor,
  beginTransaction: (id, db, session) => control(session, () => begin(id, db, session)),
  commitTransaction: (session) => control(session, () => end(session, true)),
  rollbackTransaction: (session) => control(session, () => end(session, false)),
  releaseSession(session) {
    sessions.delete(session)
    for (const [key, c] of cursors) if (c.session === session) closeCursor(key)
  }
}
