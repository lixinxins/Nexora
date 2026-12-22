// Preserve offsets for CodeMirror, risk review, parameters and the mock executor.
export function parseScript(text, engine = 'SQLite') {
  if (engine === 'Redis' || engine === 'MongoDB') {
    const sql = text.trim().replace(/;$/, '')
    if (!sql) return []
    let keyword = sql.split(/\s+/)[0]
    try {
      if (engine === 'MongoDB') keyword = Object.keys(JSON.parse(sql))[0]
      else if (sql.startsWith('[')) keyword = JSON.parse(sql)[0]
    } catch { /* 后台给出具体格式错误 */ }
    const kind = String(keyword).toUpperCase()
    const write = engine === 'MongoDB'
      ? !['FIND','COUNT','DISTINCT','LISTCOLLECTIONS','PING'].includes(kind)
      : !['GET','MGET','HGET','HGETALL','SCARD','SMEMBERS','LRANGE','ZRANGE','PING','TYPE','TTL','SCAN','DBSIZE'].includes(kind)
    const from = text.indexOf(sql)
    return [{sql, code:sql, from, to:from+sql.length, kind, write, risk:write ? '可能修改数据' : '', parameters:[], control:false}]
  }
  const mysql = /mysql|mariadb|tidb/i.test(engine)
  const mssql = /sql.?server|mssql/i.test(engine)
  const oracle = /oracle/i.test(engine)
  const parts = []
  let start = 0,
    mask = '',
    delimiter = ';',
    i = 0
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  function finish(end, next) {
    const raw = text.slice(start, end)
    const left = raw.length - raw.trimStart().length
    const sql = raw.trim()
    if (mask.trim()) {
      const code = mask.slice(left, left + sql.length)
      parts.push({ sql, code, from: start + left, to: end, ...classify(code) })
    }
    start = i = next
    mask = ''
  }
  while (i < text.length) {
    if ((!i || text[i - 1] === '\n') && (mysql || mssql || oracle)) {
      const line = text.slice(i, text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i)).trim()
      const change = mysql && /^delimiter\s+(\S+)$/i.exec(line)
      if (change || (mssql && /^go$/i.test(line)) || (oracle && line === '/')) {
        const nl = text.indexOf('\n', i)
        finish(i, nl < 0 ? text.length : nl + 1)
        if (change) delimiter = change[1]
        continue
      }
    }
    if (text.startsWith(delimiter, i)) {
      const compound =
        delimiter === ';' &&
        ((/^\s*create\s+(?:temp(?:orary)?\s+)?trigger\b/i.test(mask) &&
          (mask.match(/\b(begin|case)\b/gi)?.length || 0) > (mask.match(/\bend\b/gi)?.length || 0)) ||
          (oracle &&
            /^\s*(?:begin|declare|create\s+(?:or\s+replace\s+)?(?:procedure|function|trigger|package))\b/i.test(
              mask
            )))
      if (!compound) {
        finish(i, i + delimiter.length)
        continue
      }
    }
    const c = text[i]
    let end = i
    if (text.startsWith('--', i) || (mysql && c === '#')) {
      end = text.indexOf('\n', i)
      if (end < 0) end = text.length
    } else if (text.startsWith('/*', i)) {
      end = text.indexOf('*/', i + 2)
      end = end < 0 ? text.length : end + 2
    } else if (c === "'" || c === '"' || c === '\x60' || (c === '[' && (mssql || engine === 'SQLite'))) {
      const close = c === '[' ? ']' : c
      end = i + 1
      while (end < text.length) {
        if (text[end] === '\\' && (mysql || (c === "'" && /[eE]/.test(text[i - 1] || '')))) end += 2
        else if (text[end++] === close) {
          if (text[end] !== close) break
          end++
        }
      }
      mask += '_' + blank(text.slice(i + 1, end))
      i = end
      continue
    } else if (c === '$' && !mysql) {
      const tag = /^\$(?:\w+)?\$/.exec(text.slice(i))?.[0]
      if (tag) {
        end = text.indexOf(tag, i + tag.length)
        end = end < 0 ? text.length : end + tag.length
      }
    }
    if (end > i) {
      mask += blank(text.slice(i, end))
      i = end
    } else mask += text[i++]
  }
  finish(i, i)
  return parts
}

function classify(code) {
  let depth = 0,
    top = ''
  for (const c of code) {
    if (c === '(') depth++
    top += depth ? ' ' : c
    if (c === ')') depth = Math.max(0, depth - 1)
  }
  top = top.trim().toUpperCase()
  const keyword = top.match(/^\w+/)?.[0] || 'SQL'
  const kind =
    keyword === 'WITH' ? top.match(/\b(SELECT|UPDATE|DELETE|REPLACE|INSERT|MERGE)\b/)?.[1] || keyword : keyword
  const control = /^(?:BEGIN|START|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)$/.test(kind)
  const read =
    (/^(?:SELECT|VALUES|SHOW|DESC|DESCRIBE)$/.test(kind) &&
      !/\bINTO\b/.test(top) &&
      !/\b(?:update|insert|delete|merge)\b/i.test(code)) ||
    (kind === 'PRAGMA' &&
      /^\s*pragma\s+(?:table_info|table_xinfo|database_list|index_list|index_info|foreign_key_list|compile_options)\b/i.test(
        code
      ) &&
      !code.includes('=')) ||
    (kind === 'EXPLAIN' && !/\banalyze\b/i.test(code))
  const write = !control && !read && kind !== 'USE'
  let risk = ''
  if (/^(DROP|TRUNCATE|GRANT|REVOKE|ATTACH|DETACH|REPLACE)$/.test(kind) || /^ALTER\b.*\bDROP\b/s.test(top))
    risk = '对象、权限或数据变更'
  if (kind === 'UPDATE' || kind === 'DELETE') {
    if (!/\bWHERE\b/.test(top)) risk = '缺少外层 WHERE 条件'
    else if (/\b(?:where|or)\s*\(*\s*(?:true\b|(\d+)\s*=\s*\1\b)/i.test(code)) risk = '条件可能匹配全部记录'
  }
  if (/^(CREATE|ALTER)\s+(?:USER|ROLE)\b/.test(top)) risk = '账户与权限变更'
  if (/^EXPLAIN\b.*\bANALYZE\b/s.test(top)) risk = '实际分析会执行语句'
  const parameters = [...new Set([...code.matchAll(/(?<!:):[a-zA-Z_]\w*/g)].map((m) => m[0]))]
  return { kind, control, write, risk, parameters }
}

export function currentPart(parts, pos) {
  return parts.find((p) => p.to >= pos) || parts.at(-1)
}

export function issueFor(message) {
  const causes = [
    [/no such table/i, '表不存在', '检查当前数据库、表名和别名。'],
    [/no such column|ambiguous column/i, '字段错误', '检查字段名及所属表，重名字段请指定表别名。'],
    [/unique constraint/i, '唯一键冲突', '请核对主键或唯一字段是否重复。'],
    [/foreign key constraint/i, '外键约束冲突', '请核对关联记录是否存在。'],
    [/not null constraint/i, '非空约束冲突', '请为必填字段提供有效值。'],
    [/datatype mismatch/i, '类型不匹配', '请核对字段类型与参数类型。'],
    [/constraint/i, '约束冲突', '检查唯一键、非空约束和关联记录。'],
    [/syntax|incomplete|unrecognized/i, '语法错误', '检查语句边界、引号和 SQLite 方言。'],
    [/locked|busy/i, '锁等待', '检查其他会话中的事务。'],
    [/permission|readonly/i, '权限不足', '检查连接权限和只读模式。'],
    [/timeout|超时/i, '执行超时', '缩小查询范围或调整查询超时。']
  ]
  const [, title, hint] = causes.find(([re]) => re.test(message)) || [
    null,
    '执行失败',
    '请核对原始错误与执行上下文。'
  ]
  return { title, hint, message }
}
