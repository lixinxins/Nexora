import { quote, read } from './tables.js'

// Return local results or explicitly simulated receipts. No system files or remote hosts are touched.
export function sidebarApi(getDb, lookup) {
  const database = (input) => getDb(input.connectionId, input.databaseName)
  const receipt = (input, description) => {
    const connection = lookup(input.connectionId)
    if (input.databaseName) database(input)
    const target = [connection.name, input.databaseName, input.tableName, input.objectName]
      .filter(Boolean)
      .join(' / ')
    return { simulated: true, message: '模拟' + description + ' · ' + target + '（未读写外部文件或服务）' }
  }
  return {
    reconnect(input) {
      const connection = lookup(input.connectionId)
      connection.open = true
      return { message: '已重新打开模拟连接' }
    },
    deleteObject(input) {
      const type = input.type
      if (!['view', 'index', 'trigger'].includes(type)) throw Error('模拟库不支持删除该类型的对象')
      database(input).run('DROP ' + type.toUpperCase() + ' ' + quote(input.objectName))
    },
    definition(input) {
      const { objectName, type } = input
      const db = database(input)
      const row = read(db, 'SELECT sql FROM sqlite_master WHERE type = ? AND name = ?', [type, objectName]).rows[0]
      if (!row?.sql) throw Error('模拟库暂无该对象的定义')
      return { sql: row.sql + ';' }
    },
    exportData(input) {
      const { tableName, format } = input
      const db = database(input)
      if (format === 'excel') return receipt(input, '导出 Excel')
      if (format === 'schema' || format === 'full' || format === 'data') {
        const sources = read(
          db,
          "SELECT name,sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name"
        ).rows.filter((row) => (tableName ? row.name === tableName : true))
        const lines = []
        for (const row of sources) {
          if (format !== 'data') lines.push(row.sql + ';')
          if (format === 'schema' || /^CREATE VIEW/i.test(row.sql)) continue
          const fields = read(db, 'SELECT name FROM pragma_table_info(?)', [row.name]).rows
          const values = fields.map((c) => 'quote(' + quote(c.name) + ')').join(',')
          const stmt = db.prepare('SELECT ' + values + ' FROM ' + quote(row.name))
          try {
            while (stmt.step())
              lines.push('INSERT INTO ' + quote(row.name) + ' VALUES (' + stmt.get().join(', ') + ');')
          } finally {
            stmt.free()
          }
        }
        if (format !== 'data') {
          const extras = read(
            db,
            "SELECT tbl_name,sql FROM sqlite_master WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name"
          ).rows
          for (const item of extras) if (!tableName || item.tbl_name === tableName) lines.push(item.sql + ';')
        }
        return { content: lines.join('\n'), extension: 'sql' }
      }
      const { columns, rows } = read(db, 'SELECT * FROM ' + quote(tableName))
      if (format === 'json') return { content: JSON.stringify(rows, null, 2), extension: 'json' }
      const values = rows.map((row) => columns.map((key) => row[key]))
      if (format === 'markdown') {
        const line = (cells) =>
          '| ' +
          cells
            .map((cell) =>
              String(cell ?? '')
                .replaceAll('|', '\\|')
                .replace(/\r?\n/g, '<br>')
            )
            .join(' | ') +
          ' |'
        return { content: [columns, columns.map(() => '---'), ...values].map(line).join('\n'), extension: 'md' }
      }
      const escape = (value) => {
        const str = String(value ?? '')
        const safe = typeof value === 'string' && /^[\s]*[=+\-@]/.test(str) ? "'" + str : str
        return '"' + safe.replaceAll('"', '""') + '"'
      }
      return {
        content: '\uFEFF' + [columns, ...values].map((row) => row.map(escape).join(',')).join('\r\n'),
        extension: 'csv'
      }
    },
    importData: (input) => receipt(input, '导入表数据'),
    runSqlFile: (input) => receipt(input, '运行 SQL 文件'),
    maintain: (input) => receipt(input, input.label),
    objectAction: (input) => receipt(input, input.label)
  }
}
