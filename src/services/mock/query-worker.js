import initSqlJs from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { parseScript } from '../../shared/query-script.js'

// Each live cursor owns its SQLite snapshot. Terminating it cannot affect other tabs.
const ready = initSqlJs({ locateFile: () => wasmUrl })
let db,
  stmt,
  pending,
  buffered,
  offset = 0,
  size

function row() {
  return stmt
    .get(null, { useBigInt: true })
    .map((v) =>
      typeof v === 'bigint' && v <= Number.MAX_SAFE_INTEGER && v >= Number.MIN_SAFE_INTEGER ? Number(v) : v
    )
}
function page() {
  if (buffered) {
    const rows = buffered.slice(offset, offset + size)
    offset += rows.length
    return { rows, done: offset >= buffered.length }
  }
  const rows = []
  if (pending) rows.push(pending)
  pending = null
  while (stmt.step()) {
    const next = row()
    if (rows.length === size) {
      pending = next
      break
    }
    rows.push(next)
  }
  return { rows, done: !pending }
}
function describe(sql, columns) {
  // Limit editing to direct SELECT * with a stable primary key. Never guess the source of an expression.
  const match =
    /^\s*select\s*\*\s*from\s+("[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[\w\u4e00-\u9fff]+)(?:\s+(?:where|order\s+by|limit)\b[\s\S]*)?$/i.exec(
      sql
    )
  if (!match || /\b(join|union|except|intersect|group|having)\b/i.test(sql)) return {}
  const table = match[1].replace(/^["\x60\[]|["\x60\]]$/g, '')
  const meta = db.exec(
    "SELECT name,type,pk,hidden FROM pragma_table_xinfo(?) WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name=? COLLATE NOCASE)",
    [table, table]
  )[0]?.values
  if (
    !meta ||
    meta.length !== columns.length ||
    meta.some(([name, , , hidden], i) => hidden || name !== columns[i])
  )
    return {}
  const fields = meta.map(([name, type, pk]) => ({ name, type, primary: !!pk }))
  return { fields, editable: fields.some((f) => f.primary) ? { table, fields } : null }
}

async function start(input) {
  const SQL = await ready
  db = new SQL.Database(input.bytes)
  db.run('PRAGMA foreign_keys=ON')
  size = input.size
  const parts = parseScript(input.sql, 'SQLite')
  const { sql, kind, write, parameters, code } = parts[0] || {}
  if (!sql || parts.length !== 1) throw Error('模拟执行器只接受单条 SQLite 语句，请检查方言和语句边界。')
  if (/[?]|(?:^|[\s=,(])[@$][\w]+/.test(code)) throw Error('请使用 :name 形式的命名参数。')
  if (parameters.some((k) => !Object.hasOwn(input.params, k))) throw Error('缺少查询参数，请检查参数名称。')
  if (input.readOnly || !write) db.run('PRAGMA query_only=ON')
  const bindings = Object.fromEntries(parameters.map((k) => [k, input.params[k]]))
  const info = {}
  if (input.profile) {
    const start = performance.now()
    const measure = db.prepare(input.profile)
    try {
      if (parameters.length) measure.bind(bindings)
      let count = 0
      while (measure.step()) count++
      info.profile = { count, durationMs: (performance.now() - start).toFixed(2) }
    } finally {
      measure.free()
    }
  }
  const statements = db.iterateStatements(sql)
  stmt = statements.next().value
  if (!stmt) throw Error('没有可执行的 SQL')
  const columns = stmt.getColumnNames()
  if (parameters.length) stmt.bind(bindings)
  if (columns.length) {
    info.columns = columns
    Object.assign(info, describe(sql, columns))
    info.fields ??= columns.map((name) => ({ name }))
  }
  if (!write || input.readOnly) return { ...info, ...page() }
  // A writing statement, including RETURNING, must finish before any change is published.
  buffered = []
  while (stmt.step()) {
    if (buffered.length >= 50000) throw Error('模拟写入最多返回 50000 行，本条修改未提交。')
    buffered.push(row())
  }
  if (!statements.next().done) throw Error('检测到额外语句，已拒绝提交。')
  if (/^(INSERT|UPDATE|DELETE|REPLACE)$/.test(kind)) {
    info.affectedRows = db.getRowsModified()
    if (/^(INSERT|REPLACE)$/.test(kind) && info.affectedRows) {
      info.insertId = db.exec('SELECT last_insert_rowid()', null, { useBigInt: true })[0]?.values[0][0]?.toString()
    }
  }
  return { ...info, ...(columns.length ? page() : { done: true }), bytes: db.export() }
}

self.onmessage = async ({ data }) => {
  try {
    const result = data.more ? page() : await start(data)
    self.postMessage({ result })
  } catch (e) {
    self.postMessage({ error: e.message || String(e) })
  }
}
