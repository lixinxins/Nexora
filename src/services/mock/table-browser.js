import { quote, read, atomic } from './tables.js'
import { literal } from '../../utils/sql-values.js'

// SQLite in the mock worker owns the original rows. The UI sends row offsets within
// a specific page token, never a visual index after filtering or sorting.
function inspect(db, name) {
  const object = read(
    db,
    "SELECT type,sql FROM sqlite_master WHERE name=? COLLATE NOCASE AND type IN ('table','view')",
    [name]
  ).rows[0]
  if (!object) throw Error('表或视图不存在，请刷新连接')
  const references = read(db, 'SELECT * FROM pragma_foreign_key_list(?)', [name]).rows
  const covered = new Map()
  for (const index of read(db, 'SELECT name FROM pragma_index_list(?)', [name]).rows) {
    for (const col of read(db, 'SELECT name FROM pragma_index_info(?)', [index.name]).rows)
      covered.set(col.name, [...(covered.get(col.name) || []), index.name])
  }
  const fields = read(db, 'SELECT * FROM pragma_table_xinfo(?)', [name])
    .rows.filter((f) => f.hidden !== 1)
    .map((f) => {
      const fk = references.find((r) => r.from === f.name)
      let ref
      if (fk && references.filter((r) => r.id === fk.id).length === 1) {
        const col = fk.to || read(db, 'SELECT name FROM pragma_table_info(?) WHERE pk=1', [fk.table]).rows[0]?.name
        if (col) ref = { table: fk.table, column: col }
      }
      return {
        name: f.name,
        type: f.type,
        primary: !!f.pk,
        nullable: !f.notnull && !f.pk,
        generated: !!f.hidden,
        defaultSql: f.dflt_value,
        indexes: covered.get(f.name) || [],
        ref
      }
    })
  const keys = fields.flatMap((f, i) => (f.primary ? [i] : []))
  if (keys.length === 1 && /^integer$/i.test(fields[keys[0]].type) && !/without\s+rowid/i.test(object.sql))
    fields[keys[0]].auto = true
  return { fields, keys, view: object.type === 'view', definition: object.sql }
}
function queryRows(db, sql) {
  const stmt = db.prepare(sql)
  try {
    const rows = []
    while (stmt.step())
      rows.push(
        stmt
          .get(null, { useBigInt: true })
          .map((v) =>
            typeof v === 'bigint' && v <= Number.MAX_SAFE_INTEGER && v >= Number.MIN_SAFE_INTEGER ? Number(v) : v
          )
      )
    return rows
  } finally {
    stmt.free()
  }
}
function buildSelect(input, meta) {
  const { tableName, filter, search, sort = [], limit, offset, after } = input
  const names = meta.fields.map((f) => f.name)
  function column(name) {
    if (!names.includes(name)) throw Error('字段不存在，请检查筛选或排序条件')
    return quote(name)
  }
  const ops = new Map(
    Object.entries({
      equals: '=',
      notEquals: '<>',
      greaterThan: '>',
      lessThan: '<',
      greaterThanOrEqual: '>=',
      lessThanOrEqual: '<='
    })
  )
  function condition({ column: name, operator, value }) {
    const col = column(name)
    const arg = literal(value)
    if (operator === 'contains' || operator === 'startsWith')
      return 'instr(' + col + ', ' + arg + ') ' + (operator === 'contains' ? '> 0' : '= 1')
    if (operator === 'isNull') return col + ' IS NULL'
    if (operator === 'isNotNull') return col + ' IS NOT NULL'
    if (operator === 'isEmpty') return col + " = ''"
    if (operator === 'isNotEmpty') return col + " <> ''"
    if (operator === 'isEmptyOrNull') return '(' + col + ' IS NULL OR ' + col + " = '')"
    if (!ops.has(operator)) throw Error('筛选条件无效')
    return col + ' ' + ops.get(operator) + ' ' + arg
  }
  const constraints = []
  if (filter?.filters.length) {
    const groups = new Map()
    for (const f of filter.filters) {
      const id = f.group || 1
      if (!groups.has(id)) groups.set(id, [])
      groups.get(id).push(condition(f))
    }
    const terms = [...groups.values()].map(
      (list) => '(' + list.join(filter.logic === 'OR' ? ' OR ' : ' AND ') + ')'
    )
    constraints.push('(' + terms.join(filter.groupLogic === 'OR' ? ' OR ' : ' AND ') + ')')
  }
  if (search?.value) {
    const cols = search.column ? [search.column] : names
    constraints.push(
      '(' +
        cols
          .map((c) => 'instr(lower(CAST(' + column(c) + ' AS TEXT)), lower(' + literal(search.value) + ')) > 0')
          .join(' OR ') +
        ')'
    )
  }
  const order = [...sort]
  for (const i of meta.keys) if (!order.some((s) => s.name === names[i])) order.push({ name: names[i], dir: 1 })
  const clause = order.map((s) => column(s.name) + (s.dir === -1 ? ' DESC' : ' ASC')).join(', ')
  const source = ' FROM ' + quote(tableName)
  const where = () => (constraints.length ? ' WHERE ' + constraints.join(' AND ') : '')
  const countSql = 'SELECT COUNT(*)' + source + where()
  const seek = order.length === 1 && meta.keys.length === 1 && meta.fields[meta.keys[0]].auto
  if (seek && after != null)
    constraints.push(column(order[0].name) + (order[0].dir === -1 ? ' < ' : ' > ') + literal(after))
  const start = seek && after != null ? 0 : offset
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500)
    throw Error('分页参数无效')
  const base = 'SELECT *' + source + where() + (clause ? ' ORDER BY ' + clause : '') + ' LIMIT '
  const page = (n) => base + n + (start ? ' OFFSET ' + start : '')
  return { sql: page(limit), probe: page(limit + 1), countSql, seek }
}
const equal = (a, b) =>
  a === b ||
  (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]))
function writeFailure(error) {
  return error.message
    .replace('UNIQUE constraint failed:', '主键或唯一字段重复 ·')
    .replace('NOT NULL constraint failed:', '字段不能为空 ·')
    .replace('FOREIGN KEY constraint failed', '关联记录不存在，或该记录仍被其他表引用')
    .replace('CHECK constraint failed:', '未满足表的检查约束 ·')
    .replace('datatype mismatch', '字段类型不匹配')
}
function compact(value) {
  if (value instanceof Uint8Array) return { deferred: 'binary', size: value.length }
  if (typeof value === 'string' && value.length > 4096)
    return { deferred: 'text', size: value.length, preview: value.slice(0, 120) }
  return value
}

export function tableBrowser(dbFor, lookup) {
  const pages = new Map()
  const dbOf = (i) => dbFor(i.connectionId, i.databaseName)
  function pageOf(token) {
    const page = pages.get(token)
    if (!page) throw Error('页面已过期，请刷新后重试')
    return page
  }
  function makeCommands(page, edits, previewOnly) {
    const { fields, keys, view } = page.meta
    if (view) throw Error('视图只读')
    const table = quote(page.input.tableName)
    return edits.map(({ index, changes, deleted }) => {
      const add = index < 0
      const original = page.rows[index]
      if (!add && (!original || !keys.length || keys.some((i) => original[i] == null)))
        throw Error('缺少完整主键，不能修改或删除')
      const where = add
        ? ''
        : ' WHERE ' + keys.map((i) => quote(fields[i].name) + ' IS ' + literal(original[i])).join(' AND ')
      const params = []
      const bind = (value) => {
        if (typeof value === 'bigint') return String(value)
        params.push(typeof value === 'boolean' ? Number(value) : value)
        return '?' + params.length
      }
      const cols = []
      const values = []
      for (const [key, value] of Object.entries(deleted ? {} : changes)) {
        const field = fields[key]
        if (!field || field.generated || (!add && field.primary)) throw Error('该字段不可编辑')
        cols.push(quote(field.name))
        if (value?.useDefault) values.push(field.defaultSql ?? 'NULL')
        else values.push(bind(value))
      }
      let sql
      if (add)
        sql =
          'INSERT INTO ' +
          table +
          (cols.length ? ' (' + cols.join(', ') + ') VALUES (' + values.join(', ') + ')' : ' DEFAULT VALUES')
      else if (deleted) sql = 'DELETE FROM ' + table + where
      else sql = 'UPDATE ' + table + ' SET ' + cols.map((col, i) => col + ' = ' + values[i]).join(', ') + where
      const preview = previewOnly && sql.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\?(\d+)/g, (s, n) =>
        n ? literal(params[n - 1]) : s
      )
      return { index, original, sql, params, preview, where }
    })
  }
  return {
    browse(input) {
      const start = performance.now()
      const db = dbOf(input)
      const meta = inspect(db, input.tableName)
      const { sql, probe, countSql, seek } = buildSelect(input, meta)
      const rows = queryRows(db, probe)
      const hasNext = rows.length > input.limit
      if (hasNext) rows.pop()
      const total =
        !hasNext && (rows.length || !input.offset)
          ? input.offset + rows.length
          : input.count
            ? read(db, countSql).rows[0]['COUNT(*)']
            : null
      const token = crypto.randomUUID()
      pages.set(token, { input, meta, rows })
      return {
        token,
        fields: meta.fields,
        view: meta.view,
        rows: rows.map((row) => row.map(compact)),
        total,
        hasNext,
        sql,
        nextKey: seek && hasNext ? rows.at(-1)[meta.keys[0]] : null,
        durationMs: Math.round(performance.now() - start)
      }
    },
    countPage(input) {
      const db = dbOf(input)
      const { countSql } = buildSelect(input, inspect(db, input.tableName))
      return { total: read(db, countSql).rows[0]['COUNT(*)'] }
    },
    releasePage(token) {
      pages.delete(token)
    },
    rebasePage(token, conflicts) {
      const page = pageOf(token)
      for (const { index, current } of conflicts) if (current) page.rows[index] = current
      return { rows: page.rows.map((row) => row.map(compact)) }
    },
    readCells(token, indices, columns, options = {}) {
      const page = pageOf(token)
      if (options.findText) {
        return { matches: options.cells.filter(([i, c]) => page.rows[i][c].toLowerCase().includes(options.findText)) }
      }
      if (options.textOffset != null) {
        const text = page.rows[indices[0]][columns[0]]
        const end = Math.min(text.length, options.textOffset + 65536)
        return { chunk: text.slice(options.textOffset, end), end, total: text.length }
      }
      return { rows: indices.map((i) => columns.map((c) => page.rows[i][c])) }
    },
    changePage({ token, edits, preview, unlocked }) {
      const page = pageOf(token)
      const db = dbOf(page.input)
      if (lookup(page.input.connectionId).environment === 'production' && !unlocked)
        throw Error('生产环境只读，请先解锁')
      if (inspect(db, page.input.tableName).definition !== page.meta.definition)
        throw Error('表结构已变化，请先核对字段')
      const commands = makeCommands(page, edits, preview)
      if (preview) return { sql: commands.map((c) => c.preview + ';').join('\n') }
      const table = quote(page.input.tableName)
      const conflicts = []
      for (const cmd of commands) {
        if (!cmd.original) continue
        const current = queryRows(db, 'SELECT * FROM ' + table + cmd.where + ' LIMIT 2')
        if (current.length !== 1 || cmd.original.some((v, i) => !equal(v, current[0][i])))
          conflicts.push({ index: cmd.index, current: current[0] })
      }
      if (conflicts.length) return { success: false, conflicts, message: '原始记录已变化，本次修改未提交' }
      const foreignKeys = read(db, 'PRAGMA foreign_keys').rows[0].foreign_keys
      db.run('PRAGMA foreign_keys = ON')
      try {
        atomic(db, () => {
          for (const cmd of commands) {
            try {
              db.run(cmd.sql, cmd.params)
              if (db.getRowsModified() !== 1) throw Error('影响记录数异常')
            } catch (e) {
              throw Error(
                (cmd.index < 0 ? '新增记录 ' + -cmd.index : '原始记录 ' + (page.input.offset + cmd.index + 1)) +
                  ' · ' +
                  writeFailure(e)
              )
            }
          }
          if (read(db, 'PRAGMA foreign_key_check(' + table + ')').rows.length) throw Error('存在外键约束冲突')
        })
      } finally {
        if (!foreignKeys) db.run('PRAGMA foreign_keys = OFF')
      }
      pages.delete(token)
      return { message: '已保存 ' + commands.length + ' 条变更' }
    }
  }
}
