// All SQL is evaluated in disposable sql.js databases inside the mock worker.
// SQLite does not persist designer annotations. Bind them to this mock database only.
export const annotations = new WeakMap()
export const quote = (name) => '"' + name.replaceAll('"', '""') + '"'
export function read(db, sql, params = []) {
  const stmt = db.prepare(sql, params)
  try {
    const columns = stmt.getColumnNames()
    const rows = []
    while (stmt.step()) rows.push(stmt.getAsObject())
    return { columns, rows }
  } finally {
    stmt.free()
  }
}
function fields(db, name) {
  const columns = read(db, 'SELECT * FROM pragma_table_info(?)', [name]).rows
  if (!columns.length) throw Error('表不存在：' + name)
  return columns
}
export function describe(db, name) {
  const notes = annotations.get(db)
  const objects = read(
    db,
    "SELECT name,type,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name"
  ).rows
  const tableNotes = new Map(
    objects
      .filter((o) => o.type === 'table' && o.sql === notes?.get(o.name)?.sql)
      .map((o) => [o.name, notes?.get(o.name)])
  )
  const names = (type) => objects.filter((o) => o.type === type).map((o) => o.name)
  return {
    name,
    charset: 'UTF-8',
    views: names('view'),
    indexes: names('index').filter((name) => !name.startsWith('sqlite_')),
    triggers: names('trigger'),
    functions: [],
    procedures: [],
    tables: names('table').map((table) => ({
      name: table,
      comment: tableNotes.get(table)?.comment || '',
      indexes: read(db, "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL", [
        table
      ]).rows.map((row) => row.name),
      foreignKeys: read(db, 'SELECT * FROM pragma_foreign_key_list(?)', [table]).rows.map(
        (f) => 'fk_' + table + '_' + f.id + ' (' + f.from + ') -> ' + f.table + '(' + (f.to || '主键') + ')'
      ),
      checks: [],
      triggers: read(db, "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?", [table]).rows.map(
        (row) => row.name
      ),
      columns: fields(db, table).map((c) => ({
        name: c.name,
        type: c.type,
        comment: tableNotes.get(table)?.comments?.get(c.name) || '',
        nullable: !c.notnull && !c.pk,
        isPrimaryKey: !!c.pk
      }))
    }))
  }
}
function filterSql({ filters = [], logic } = {}) {
  const params = []
  const clauses = filters.map(({ column, operator, value }) => {
    const key = quote(column)
    const unary = { isEmpty: "= ''", isNotEmpty: "<> ''", isNull: 'IS NULL', isNotNull: 'IS NOT NULL' }
    if (operator === 'isEmptyOrNull') return '(' + key + ' IS NULL OR ' + key + " = '')"
    if (Object.hasOwn(unary, operator)) return key + ' ' + unary[operator]
    params.push(value)
    if (operator === 'contains' || operator === 'startsWith')
      return 'instr(' + key + ', ?) ' + (operator === 'contains' ? '> 0' : '= 1')
    const op = {
      equals: '=',
      notEquals: '<>',
      greaterThan: '>',
      greaterThanOrEqual: '>=',
      lessThan: '<',
      lessThanOrEqual: '<='
    }[operator]
    if (!op) throw Error('不支持的过滤方式')
    return key + ' ' + op + ' ?'
  })
  return { where: clauses.length ? ' WHERE ' + clauses.join(logic === 'OR' ? ' OR ' : ' AND ') : '', params }
}
export function atomic(db, fn) {
  db.run('SAVEPOINT mock_edit')
  try {
    const result = fn()
    db.run('RELEASE mock_edit')
    return result
  } catch (e) {
    db.run('ROLLBACK TO mock_edit')
    db.run('RELEASE mock_edit')
    throw e
  }
}
function writeRow(db, { tableName, primaryKeyValues, changes }, remove) {
  const keys = fields(db, tableName)
    .filter((c) => c.pk)
    .map((c) => c.name)
  if (!keys.length || keys.some((k) => primaryKeyValues[k] == null)) throw Error('缺少完整主键')
  const sql = remove
    ? 'DELETE FROM ' + quote(tableName)
    : 'UPDATE ' +
      quote(tableName) +
      ' SET ' +
      Object.keys(changes)
        .map((k) => quote(k) + '=?')
        .join(',')
  db.run(sql + ' WHERE ' + keys.map((k) => quote(k) + '=?').join(' AND '), [
    ...Object.values(changes || {}),
    ...keys.map((k) => primaryKeyValues[k])
  ])
  if (!db.getRowsModified()) throw Error('记录已不存在，请刷新')
}
function createSql(input, name) {
  const keys = input.columns.filter((c) => c.primaryKey).map((c) => quote(c.name))
  const fields = input.columns.map((c) => {
    const type = c.typeDefinition || c.type || 'TEXT'
    if (!/^[\w ]+(\([\d, ]+\))?$/.test(type)) throw Error('模拟库不支持该字段类型')
    return (
      quote(c.name) +
      ' ' +
      type +
      (c.notNull ? ' NOT NULL' : '') +
      (c.defaultValue != null ? " DEFAULT '" + String(c.defaultValue).replaceAll("'", "''") + "'" : '')
    )
  })
  if (keys.length) fields.push('PRIMARY KEY (' + keys.join(',') + ')')
  return 'CREATE TABLE ' + quote(name) + ' (' + fields.join(',') + ')'
}
export function tableApi(getDb) {
  const target = (i) => getDb(i.connectionId, i.databaseName)
  return {
    readData(id, name, tableName, limit, offset, filter) {
      const db = getDb(id, name)
      const { where, params } = filterSql(filter || {})
      const from = ' FROM ' + quote(tableName) + where
      const data = read(db, 'SELECT *' + from + ' LIMIT ? OFFSET ?', [...params, limit, offset])
      const totalRows = read(db, 'SELECT count(*) AS n' + from, params).rows[0].n
      const primaryKeys = fields(db, tableName)
        .filter((c) => c.pk)
        .map((c) => c.name)
      return {
        ...data,
        totalRows,
        editable: !primaryKeys.length
          ? undefined
          : {
              tableName,
              primaryKeys,
              columns: data.columns.map((name) => ({
                resultName: name,
                sourceName: name,
                primaryKey: primaryKeys.includes(name)
              }))
            }
      }
    },
    updateRow: (input) => writeRow(target(input), input, false),
    updateRows(input) {
      const db = target(input)
      atomic(db, () => {
        for (const row of input.rows) writeRow(db, { ...row, tableName: input.tableName }, false)
      })
    },
    changeTables({ connectionId, databaseName, names, action }) {
      const db = getDb(connectionId, databaseName)
      if (!['delete', 'truncate'].includes(action)) throw Error('无效的表操作')
      atomic(db, () => {
        for (const name of names) db.run((action === 'delete' ? 'DROP TABLE ' : 'DELETE FROM ') + quote(name))
      })
    },
    deleteRow: (input) => writeRow(target(input), input, true),
    create(i) {
      const db = target(i)
      const ddl = createSql(i, i.tableName)
      atomic(db, () => {
        if (i.rebuild) {
          const refs = read(db, "SELECT t.name FROM sqlite_master t JOIN pragma_foreign_key_list(t.name) f WHERE t.type='table' AND f.[table] = ? COLLATE NOCASE AND t.name <> f.[table] COLLATE NOCASE LIMIT 1", [i.tableName])
          if (refs.rows.length) throw Error('其他表通过外键引用该表，无法删除重建')
          db.run('DROP TABLE ' + quote(i.tableName))
        }
        db.run(ddl)
      })
    },
    rename(i) {
      target(i).run('ALTER TABLE ' + quote(i.currentTableName) + ' RENAME TO ' + quote(i.newTableName))
    },
    truncate(id, name, t) {
      getDb(id, name).run('DELETE FROM ' + quote(t))
    },
    delete(id, name, t) {
      getDb(id, name).run('DROP TABLE ' + quote(t))
    },
    copy(i) {
      const db = target(i)
      if (i.targetDatabaseName && i.targetDatabaseName !== i.databaseName) throw Error('跨库请用数据传输')
      const sql = read(db, "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", [i.sourceTableName])
        .rows[0].sql
      const header = /^CREATE\s+TABLE\s+(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s("'`\[]+)\s*\(/i.exec(sql)
      if (!header) throw Error('原表定义不支持复制')
      atomic(db, () => {
        db.run('CREATE TABLE ' + quote(i.targetTableName) + ' ' + sql.slice(header[0].length - 1))
        if (i.includeData)
          db.run('INSERT INTO ' + quote(i.targetTableName) + ' SELECT * FROM ' + quote(i.sourceTableName))
      })
    },
    transferDataPage(i) {
      const src = getDb(i.sourceConnectionId, i.sourceDatabaseName),
        dst = getDb(i.targetConnectionId, i.targetDatabaseName)
      if (src === dst && i.sourceTableName === i.targetTableName) throw Error('源表和目标表相同')
      const { columns, rows } = read(src, 'SELECT * FROM ' + quote(i.sourceTableName) + ' LIMIT ? OFFSET ?', [
        i.limit,
        i.offset
      ])
      atomic(dst, () => {
        if (i.clearFirst && !i.offset && rows.length) dst.run('DELETE FROM ' + quote(i.targetTableName))
        for (const row of rows)
          dst.run(
            'INSERT INTO ' +
              quote(i.targetTableName) +
              ' (' +
              columns.map(quote).join(',') +
              ') VALUES (' +
              columns.map(() => '?').join(',') +
              ')',
            Object.values(row)
          )
      })
      return {
        readRows: rows.length,
        writtenRows: rows.length,
        nextOffset: i.offset + rows.length,
        done: rows.length < i.limit
      }
    }
  }
}
