import { tableNameError } from './table-name.js'
import { isMysqlFamily, quoteIdentifier, quoteSqlString, tableReference } from './engine-capabilities.js'

export const rules = ['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION', 'SET DEFAULT']
export const engines = ['InnoDB', 'MyISAM', 'MEMORY']
export const collations = {
  utf8mb4: ['utf8mb4_general_ci', 'utf8mb4_unicode_ci', 'utf8mb4_bin'],
  utf8mb3: ['utf8mb3_general_ci', 'utf8mb3_unicode_ci', 'utf8mb3_bin'],
  latin1: ['latin1_swedish_ci', 'latin1_general_ci', 'latin1_bin']
}
export const options = { tableEngine: 'InnoDB', tableCharset: 'utf8mb4', tableCollation: 'utf8mb4_general_ci' }
export const defaults = {
  none: '无默认值',
  text: '字符串',
  number: '数字',
  null: '空值 NULL',
  CURRENT_TIMESTAMP: '当前时间',
  CURRENT_DATE: '当前日期',
  CURRENT_TIME: '当前时刻',
  original: '保留原表达式'
}
export function typesFor(engine) {
  const common = 'CHAR VARCHAR TEXT SMALLINT INTEGER BIGINT DECIMAL NUMERIC REAL DATE TIME TIMESTAMP BOOLEAN JSON'
  if (isMysqlFamily(engine))
    return 'VARCHAR INT BIGINT TINYINT SMALLINT MEDIUMINT INTEGER DECIMAL FLOAT DOUBLE BIT CHAR TEXT TINYTEXT MEDIUMTEXT LONGTEXT DATE TIME DATETIME TIMESTAMP YEAR BOOLEAN JSON BINARY VARBINARY BLOB TINYBLOB MEDIUMBLOB LONGBLOB'.split(
      ' '
    )
  if (engine === 'PostgreSQL')
    return [
      ...common.split(' '),
      'UUID',
      'JSONB',
      'BYTEA',
      'DOUBLE PRECISION',
      'TIMESTAMPTZ',
      'INET',
      'CIDR',
      'MACADDR',
      'HSTORE'
    ]
  return 'INTEGER TEXT REAL BLOB NUMERIC VARCHAR CHAR INT BIGINT SMALLINT DECIMAL DOUBLE FLOAT BOOLEAN DATE TIME DATETIME TIMESTAMP JSON'.split(
    ' '
  )
}
export const sized = (t) => ['CHAR', 'VARCHAR', 'BINARY', 'VARBINARY', 'DECIMAL', 'NUMERIC'].includes(t)
export const decimal = (t) => ['DECIMAL', 'NUMERIC'].includes(t)
export const integer = (t) => /^(INTEGER|TINYINT|SMALLINT|INT|MEDIUMINT|BIGINT)$/.test(t)
export function newColumn(engine, patch = {}) {
  const type = patch.type || (engine === 'SQLite' ? 'TEXT' : 'VARCHAR')
  return {
    _id: crypto.randomUUID(),
    name: '',
    type,
    length: type === 'VARCHAR' ? '255' : '',
    decimals: '',
    notNull: false,
    primaryKey: false,
    autoIncrement: false,
    comment: '',
    mode: 'none',
    defaultValue: '',
    ...patch
  }
}
export function newDesign(engine) {
  return {
    ...options,
    tableName: '',
    tableComment: '',
    indexes: [],
    foreignKeys: [],
    columns: [
      newColumn(engine, {
        name: 'id',
        type: engine === 'SQLite' ? 'INTEGER' : 'BIGINT',
        notNull: true,
        primaryKey: true,
        autoIncrement: true,
        comment: '主键 ID'
      })
    ]
  }
}
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export function typeText(c) {
  return (
    c.type +
    (sized(c.type) && c.length
      ? '(' + c.length + (decimal(c.type) && c.decimals !== '' ? ',' + c.decimals : '') + ')'
      : '')
  )
}
export function defaultText(c, engine = 'SQLite') {
  if (c.mode === 'none') return ''
  if (c.mode === 'text') return quoteSqlString(engine, c.defaultValue)
  if (c.mode === 'number' || c.mode === 'original') return c.defaultValue
  if (c.mode === 'null') return 'NULL'
  return c.mode
}
export const byId = (list, id) => list.find((c) => c._id === id)
export const primary = (d) =>
  d.columns.filter((c) => c.primaryKey).sort((a, b) => (a.pkOrder || Infinity) - (b.pkOrder || Infinity))
export function issues(d, engine, base) {
  const problems = []
  function report(tab, item, text) {
    problems.push({ tab, id: item?._id, text })
  }
  const named = (name, tab, item, seen, label) => {
    const key = name.trim().toLowerCase()
    if (!key || name !== name.trim() || name.includes('\0')) report(tab, item, label + '不能为空或包含首尾空格')
    else if (seen.has(key)) report(tab, item, label + '重复 · ' + name)
    seen.add(key)
  }
  const problem = tableNameError(engine, d.tableName)
  if (problem) problems.push({ tab: 'options', field: 'tableName', text: problem })
  if (
    isMysqlFamily(engine) &&
    (!base || ['tableEngine', 'tableCharset', 'tableCollation'].some((k) => d[k] !== base[k])) &&
    (!engines.includes(d.tableEngine) || !collations[d.tableCharset]?.includes(d.tableCollation))
  )
    report('options', null, '存储引擎或排序规则无效')
  if (!d.columns.length) report('fields', null, '至少需要一个字段')
  const names = new Set(),
    keys = primary(d)
  const validLength = (v) => /^[1-9]\d{0,5}$/.test(v)
  const auto = d.columns.filter((c) => c.autoIncrement)
  const allowedTypes = typesFor(engine)
  d.columns.forEach((c, i) => {
    const old = base && byId(base.columns, c._id)
    const error = (text) => report('fields', c, (c.name || '第 ' + (i + 1) + ' 行') + ' · ' + text)
    named(c.name, 'fields', c, names, '字段名')
    if (!allowedTypes.includes(c.type) && c.type !== old?.type) error('请选择有效字段类型')
    if (c.type.includes('\0')) error('无效字段类型')
    if (engine === 'SQLite' && c.autoIncrement && c.type !== 'INTEGER') error('SQLite 自增字段类型应为 INTEGER')
    if (c.length !== '' && (!sized(c.type) || !validLength(c.length))) error('长度或精度必须为正整数')
    if (isMysqlFamily(engine) && ['VARCHAR', 'VARBINARY'].includes(c.type) && !c.length) error('需要填写长度')
    if (
      c.decimals !== '' &&
      (!decimal(c.type) || !c.length || !/^\d+$/.test(c.decimals) || +c.decimals > +c.length)
    )
      error('小数位必须在 0 与精度之间')
    if (c.primaryKey && !c.notNull) error('主键必须非空')
    if (c.autoIncrement && (auto.length !== 1 || !integer(c.type) || keys.length !== 1 || !c.primaryKey))
      error('自增仅支持单个整数主键')
    if (c.autoIncrement && c.mode !== 'none') error('自增字段不能指定默认值')
    if (c.mode === 'null' && c.notNull) error('非空字段不能默认设为 NULL')
    if (
      !Object.hasOwn(defaults, c.mode) ||
      (c.mode === 'original' && (old?.mode !== 'original' || c.defaultValue !== old.defaultValue))
    )
      error('无效的默认值方式')
    if (c.mode === 'number' && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(c.defaultValue))
      error('请输入有效数字')
    if (c.mode === 'text' && c.defaultValue.includes('\0')) error('默认值不能包含空字符')
  })
  const indexNames = new Set(),
    fkNames = new Set()
  for (const item of d.indexes) {
    named(item.name, 'indexes', item, indexNames, '索引名')
    if (
      !item.columns.length ||
      new Set(item.columns).size !== item.columns.length ||
      item.columns.some((id) => !byId(d.columns, id))
    )
      report('indexes', item, '请为索引选择有效且不重复的字段')
  }
  for (const fk of d.foreignKeys) {
    const error = (text) => report('foreignKeys', fk, (fk.name || '外键') + ' · ' + text)
    if (fk.name || !fk.unnamed) named(fk.name, 'foreignKeys', fk, fkNames, '外键名称')
    const self = fk.referencedTable === d.tableName
    if (
      !fk.referencedTable ||
      !fk.columns.length ||
      fk.columns.length !== fk.referencedColumns.length ||
      fk.referencedColumns.some((n) => !n || (self && !d.columns.some((c) => c.name === n))) ||
      fk.columns.some((id) => !byId(d.columns, id))
    )
      error('请补全引用表及字段映射')
    if (
      new Set(fk.columns).size !== fk.columns.length ||
      new Set(fk.referencedColumns).size !== fk.referencedColumns.length
    )
      error('字段映射重复')
    if (!rules.includes(fk.onDelete) || !rules.includes(fk.onUpdate)) error('引用规则无效')
    if ([fk.onDelete, fk.onUpdate].includes('SET NULL') && fk.columns.some((id) => byId(d.columns, id)?.notNull))
      error('设置为空要求本表字段允许空值')
  }
  return problems
}
export function changes(base, d) {
  const list = []
  const add = (label, detail, risk = false) => list.push({ label, detail, risk })
  if (!base) add('新建表', d.tableName)
  else {
    if (base.tableName !== d.tableName) add('重命名表', base.tableName + ' → ' + d.tableName, true)
    for (const [key, label] of Object.entries({
      tableComment: '表注释',
      tableEngine: '存储引擎',
      tableCharset: '字符集',
      tableCollation: '排序规则'
    })) {
      if (base[key] !== d[key]) add(label, (base[key] || '未设置') + ' → ' + (d[key] || '未设置'))
    }
    const original = base.columns.filter((c) => byId(d.columns, c._id)).map((c) => c._id)
    if (
      !same(
        original,
        d.columns.filter((c) => original.includes(c._id)).map((c) => c._id)
      )
    )
      add('调整字段顺序', d.columns.map((c) => c.name).join(' → '))
  }
  const describe = (c, design, key) => {
    if (key === 'columns')
      return [
        c.name,
        typeText(c),
        c.primaryKey ? '主键' : '',
        c.notNull ? '非空' : '',
        c.autoIncrement ? '自增' : '',
        c.mode !== 'none' ? '默认 ' + defaultText(c) : '',
        c.comment
      ]
        .filter(Boolean)
        .join(' · ')
    const cols = c.columns
      .map((id) => (byId(design.columns, id)?.name || '缺少字段') + (c.desc?.includes(id) ? ' 降序' : ''))
      .join(', ')
    if (key === 'indexes') return (c.type === 'UNIQUE' ? '唯一 ' : '') + c.name + ' (' + cols + ')'
    return (
      c.name +
      ' (' +
      cols +
      ') → ' +
      c.referencedTable +
      ' (' +
      c.referencedColumns.join(', ') +
      ') · 删除时 ' +
      c.onDelete +
      ' · 更新时 ' +
      c.onUpdate
    )
  }
  for (const [key, label] of [
    ['columns', '字段'],
    ['indexes', '索引'],
    ['foreignKeys', '外键']
  ]) {
    const old = base?.[key] || []
    for (const c of old) if (!byId(d[key], c._id)) add('删除' + label, describe(c, base, key), true)
    for (const c of d[key]) {
      const prev = byId(old, c._id)
      if (!prev)
        add(
          '新增' + label,
          describe(c, d, key),
          !!base && (c.type === 'UNIQUE' || c.onDelete === 'CASCADE' || c.onUpdate === 'CASCADE')
        )
      else if (!same(prev, c))
        add(
          '修改' + label,
          describe(prev, base, key) + ' → ' + describe(c, d, key),
          key !== 'columns' ||
            typeText(c) !== typeText(prev) ||
            prev.primaryKey !== c.primaryKey ||
            prev.autoIncrement !== c.autoIncrement ||
            (!prev.notNull && c.notNull)
        )
    }
  }
  return list
}

// SQL for the mock database and the optional target-engine reference share the same field model.
export function ddl(d, engine = 'SQLite', database, schema, table = d.tableName) {
  const mysql = isMysqlFamily(engine),
    pg = engine === 'PostgreSQL',
    sqlite = engine === 'SQLite'
  const quote = (n) => quoteIdentifier(engine, n)
  const target = sqlite ? quote(table) : tableReference(engine, database, table, schema)
  const names = (ids) => ids.map((id) => quote(byId(d.columns, id).name)).join(', ')
  const fields = d.columns.map((c) => {
    let sql = quote(c.name) + ' ' + (sqlite && c.autoIncrement ? 'INTEGER' : typeText(c))
    if (sqlite && c.autoIncrement) sql += ' PRIMARY KEY AUTOINCREMENT'
    else {
      if (c.autoIncrement && pg) sql += ' GENERATED BY DEFAULT AS IDENTITY'
      if (c.notNull) sql += ' NOT NULL'
      if (c.autoIncrement && mysql) sql += ' AUTO_INCREMENT'
    }
    if (c.mode !== 'none') sql += ' DEFAULT ' + defaultText(c, engine)
    if (mysql && c.comment) sql += ' COMMENT ' + quoteSqlString(engine, c.comment)
    return sql
  })
  const keys = primary(d)
  if (keys.length && !(sqlite && keys[0].autoIncrement))
    fields.push('PRIMARY KEY (' + names(keys.map((c) => c._id)) + ')')
  const indexes = []
  for (const index of d.indexes) {
    const cols = index.columns
      .map((id) => quote(byId(d.columns, id).name) + (index.desc?.includes(id) ? ' DESC' : ''))
      .join(', ')
    if (index.implicit) fields.push('UNIQUE (' + cols + ')')
    else
      indexes.push(
        'CREATE ' +
          (index.type === 'UNIQUE' ? 'UNIQUE ' : '') +
          'INDEX ' +
          quote(index.name) +
          ' ON ' +
          target +
          ' (' +
          cols +
          ')'
      )
  }
  for (const fk of d.foreignKeys) {
    const ref = sqlite ? quote(fk.referencedTable) : tableReference(engine, database, fk.referencedTable, schema)
    fields.push(
      (fk.name ? 'CONSTRAINT ' + quote(fk.name) + ' ' : '') +
        'FOREIGN KEY (' +
        names(fk.columns) +
        ') REFERENCES ' +
        ref +
        ' (' +
        fk.referencedColumns.map(quote).join(', ') +
        ') ON DELETE ' +
        fk.onDelete +
        ' ON UPDATE ' +
        fk.onUpdate
    )
  }
  let create = 'CREATE TABLE ' + target + ' (\n  ' + fields.join(',\n  ') + '\n)'
  if (mysql)
    create +=
      ' ENGINE=' +
      d.tableEngine +
      ' DEFAULT CHARSET=' +
      d.tableCharset +
      ' COLLATE=' +
      d.tableCollation +
      (d.tableComment ? ' COMMENT=' + quoteSqlString(engine, d.tableComment) : '')
  if (pg) {
    if (d.tableComment)
      indexes.push('COMMENT ON TABLE ' + target + ' IS ' + quoteSqlString(engine, d.tableComment))
    for (const c of d.columns)
      if (c.comment)
        indexes.push(
          'COMMENT ON COLUMN ' + target + '.' + quote(c.name) + ' IS ' + quoteSqlString(engine, c.comment)
        )
  }
  return { create, indexes, columnSql: fields.slice(0, d.columns.length) }
}
