import { isMysqlFamily } from './engine-capabilities.js'

// A table name is one literal identifier, even if it contains dots or quotes.
// Never trim or rewrite it before passing it to the dialect's identifier quoter.
export function tableNameError(engine, name) {
  if (!name?.trim()) return '数据表名称不能为空'
  if (name.includes('\0')) return '表名不能包含空字符'
  const dialect = (engine || '').toLowerCase()
  if (isMysqlFamily(dialect)) {
    if (name.endsWith(' ')) return '表名不能以空格结尾'
    if (dialect !== 'tidb' && /[\u{10000}-\u{10FFFF}]/u.test(name))
      return '当前数据库的表名不支持 Unicode 补充字符'
    if (Array.from(name).length > 64) return '表名不能超过 64 个字符'
  }
  if (dialect === 'postgresql' && new TextEncoder().encode(name).length > 63)
    return 'PostgreSQL 表名不能超过 63 个 UTF-8 字节'
  if (dialect === 'sqlite' && /^sqlite_/i.test(name)) return 'SQLite 保留了以 sqlite_ 开头的表名'
  if (dialect === 'sql server') {
    if (/^#[^#]/.test(name) && name.length > 116) return '本地临时表名不能超过 116 个字符'
    if (name.length > 128) return '表名不能超过 128 个字符'
  }
  return ''
}
