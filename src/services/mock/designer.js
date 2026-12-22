import { quote, read, atomic, annotations } from './tables.js'
import {
  options,
  issues,
  changes,
  same,
  byId,
  ddl,
  typeText,
  sized,
  defaultText,
  primary
} from '../../shared/table-design.js'

const rows = (db, sql, ...values) => read(db, sql, values).rows
const schema = (db, name) =>
  rows(db, 'SELECT type,name,sql FROM sqlite_master WHERE tbl_name=? AND sql IS NOT NULL ORDER BY type,name', name)
const lower = (v) => v.toLowerCase()
function defaultOf(value) {
  if (value == null) return { mode: 'none', defaultValue: '' }
  const text = String(value)
  if (/^'(?:[^']|'')*'$/s.test(text))
    return { mode: 'text', defaultValue: text.slice(1, -1).replaceAll("''", "'") }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return { mode: 'number', defaultValue: text }
  if (/^null$/i.test(text)) return { mode: 'null', defaultValue: '' }
  if (/^CURRENT_(DATE|TIME|TIMESTAMP)$/i.test(text)) return { mode: text.toUpperCase(), defaultValue: '' }
  if (/^x'[0-9a-f]*'$/i.test(text)) return { mode: 'original', defaultValue: text }
  return { mode: 'original', defaultValue: '(' + text + ')' }
}
function inspect(db, name) {
  const objects = schema(db, name)
  const sql = objects.find((o) => o.type === 'table')?.sql
  if (!sql) throw Error('未找到数据表，请刷新连接')
  const notes = annotations.get(db)?.get(name)
  const meta = notes?.sql === sql ? notes : null
  let unsupported = ''
  if (
    /\b(CHECK|COLLATE|DEFERRABLE|GENERATED|MATCH|STRICT|VIRTUAL|WITHOUT\s+ROWID|ON\s+CONFLICT|PRIMARY\s+KEY\s+DESC)\b/i.test(
      sql
    )
  )
    unsupported = '包含高级约束、排序规则或特殊表选项'
  const columns = rows(db, 'SELECT * FROM pragma_table_xinfo(?)', name).map((f, i) => {
    const raw = f.type.trim().toUpperCase()
    const split = /^([A-Z][A-Z0-9_ ]*)\((\d+)(?:,\s*(\d+))?\)$/.exec(raw)
    const parts = split && sized(split[1]) ? split : null
    if (f.hidden || !raw || !/^[_A-Z][\w ]*(?:\(\d+(?:,\s*\d+)?\))?$/.test(raw))
      unsupported = '存在生成列、无类型字段或特殊类型'
    const auto = !!f.pk && /\bAUTOINCREMENT\b/i.test(sql)
    return {
      _id: 'c' + i,
      name: f.name,
      type: meta?.autoTypes?.get(f.name) || parts?.[1] || raw,
      length: parts?.[2] || '',
      decimals: parts?.[3] || '',
      primaryKey: !!f.pk,
      pkOrder: f.pk,
      notNull: !!(f.notnull || f.pk),
      autoIncrement: auto,
      ...defaultOf(f.dflt_value),
      comment: meta?.comments.get(f.name) || ''
    }
  })
  const idFor = (field) => columns.find((c) => lower(c.name) === lower(field || ''))?._id
  const indexes = []
  for (const row of rows(db, 'SELECT * FROM pragma_index_list(?) ORDER BY seq', name)) {
    const parts = rows(db, 'SELECT * FROM pragma_index_xinfo(?) WHERE "key"=1 ORDER BY seqno', row.name)
    if (
      row.partial ||
      parts.some((p) => !idFor(p.name) || p.coll !== 'BINARY') ||
      (row.origin === 'pk' && parts.some((p) => p.desc))
    )
      unsupported = '包含部分索引、表达式索引或特殊排序'
    if (row.origin === 'pk') continue
    indexes.push({
      _id: 'i' + indexes.length,
      name: row.name,
      type: row.unique ? 'UNIQUE' : 'INDEX',
      implicit: row.origin === 'u',
      columns: parts.map((p) => idFor(p.name)),
      desc: parts.filter((p) => p.desc).map((p) => idFor(p.name))
    })
  }
  const foreignKeys = []
  const groups = new Map()
  for (const r of rows(db, 'SELECT * FROM pragma_foreign_key_list(?) ORDER BY id DESC,seq', name)) {
    if (!groups.has(r.id)) groups.set(r.id, [])
    groups.get(r.id).push(r)
  }
  const labels = Array.from(
    sql.matchAll(/(?:CONSTRAINT\s+("(?:[^"]|"")*"|[\w]+)\s+)?FOREIGN\s+KEY\s*\(/gi),
    (m) => m[1]?.replace(/^"|"$/g, '').replaceAll('""', '') || ''
  )
  if (
    (sql.match(/\bCONSTRAINT\b/gi) || []).length !== labels.filter(Boolean).length ||
    (labels.some(Boolean) && labels.length !== groups.size)
  )
    unsupported = '包含无法完整还原的命名约束'
  for (const parts of groups.values()) {
    const r = parts[0],
      label = labels[foreignKeys.length] || ''
    const pk = rows(db, 'SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk', r.table)
    foreignKeys.push({
      _id: 'f' + foreignKeys.length,
      name: label,
      unnamed: !label,
      columns: parts.map((p) => idFor(p.from)),
      referencedTable: r.table,
      referencedColumns: parts.map((p) => p.to || pk[p.seq]?.name || ''),
      onDelete: r.on_delete,
      onUpdate: r.on_update
    })
  }
  const design = {
    ...options,
    ...meta?.options,
    tableName: name,
    tableComment: meta?.comment || '',
    columns,
    indexes,
    foreignKeys
  }
  const source = objects.map((o) => o.sql + ';').join('\n\n')
  return {
    design,
    source,
    version: JSON.stringify([objects, design]),
    unsupported,
    triggers: objects.filter((o) => o.type === 'trigger').map((o) => o.sql)
  }
}

function validateReferences(db, d) {
  const targets = new Map([[lower(d.tableName), d]])
  for (const fk of d.foreignKeys) {
    const table = lower(fk.referencedTable)
    if (!targets.has(table)) {
      const result = rows(
        db,
        "SELECT name FROM sqlite_master WHERE type='table' AND name=? COLLATE NOCASE",
        fk.referencedTable
      )[0]
      if (!result) throw Error('找不到引用表 · ' + fk.referencedTable)
      targets.set(table, inspect(db, result.name).design)
    }
    const target = targets.get(table)
    const candidates = [
      primary(target).map((c) => c._id),
      ...target.indexes.filter((i) => i.type === 'UNIQUE').map((i) => i.columns)
    ]
    if (
      !candidates.some(
        (ids) =>
          ids.length === fk.referencedColumns.length &&
          ids.every((id, i) => {
            const column = byId(target.columns, id)
            return column && lower(column.name) === lower(fk.referencedColumns[i])
          })
      )
    )
      throw Error((fk.name || '外键') + ' · 请按顺序选择引用表的完整主键或唯一键')
  }
}

function plan(db, input, engine) {
  const { draft: d, currentTableName: old } = input
  const current = old ? inspect(db, old) : null
  if (current && current.version !== input.version)
    throw Error('原表结构已变化，未覆盖原表。请先保留变更明细，再重新加载并核对差异。')
  const base = current?.design
  const errors = issues(d, engine, base)
  if (errors.length) throw Error(errors[0].text)
  if (
    old !== d.tableName &&
    rows(db, 'SELECT name FROM sqlite_master WHERE name=? COLLATE NOCASE', d.tableName).length
  )
    throw Error('该名称已被占用，请更换表名')
  if (!changes(base, d).length) throw Error('没有待保存的修改')
  validateReferences(db, d)
  if (base) {
    const required = d.columns.filter(
      (c) => c.notNull && !c.autoIncrement && c.mode === 'none' && !byId(base.columns, c._id)
    )
    if (required.length && rows(db, 'SELECT 1 FROM ' + quote(old) + ' LIMIT 1').length)
      throw Error('已有数据，新增非空字段需要先设置默认值 · ' + required.map((c) => c.name).join('、'))
  }
  const statements = []
  const name = quote(d.tableName)
  const original = (id) => byId(base.columns, id)
  const renamed = base ? d.columns.filter((c) => original(c._id) && original(c._id).name !== c.name) : []
  const definitions = ddl(d)
  let rebuild = false
  if (!base) statements.push(definitions.create, ...definitions.indexes)
  else {
    if (old !== d.tableName) statements.push('ALTER TABLE ' + quote(old) + ' RENAME TO ' + name)
    const shape = (cols) => cols.map(({ name, comment, ...rest }) => rest)
    const implicit = (arr) => arr.filter((i) => i.implicit)
    const explicit = (arr) => arr.filter((i) => !i.implicit)
    const appended = d.columns.slice(base.columns.length)
    const canAlter =
      same(shape(d.columns.slice(0, base.columns.length)), shape(base.columns)) &&
      appended.every((c) => !c.primaryKey && ['none', 'text', 'number', 'null'].includes(c.mode)) &&
      same(implicit(d.indexes), implicit(base.indexes)) &&
      same(base.foreignKeys, d.foreignKeys)
    if (!canAlter && current.unsupported) throw Error(current.unsupported + '，模拟库不支持无损重建。可单独改名。')
    if (canAlter) {
      if (current.unsupported && !same(base.indexes, d.indexes)) throw Error('该表包含高级定义，请保留原索引')
      for (const idx of explicit(base.indexes))
        if (!same(idx, byId(d.indexes, idx._id))) statements.push('DROP INDEX ' + quote(idx.name))
      for (const c of renamed)
        statements.push(
          'ALTER TABLE ' + name + ' RENAME COLUMN ' + quote(original(c._id).name) + ' TO ' + quote(c.name)
        )
      for (const definition of definitions.columnSql.slice(base.columns.length))
        statements.push('ALTER TABLE ' + name + ' ADD COLUMN ' + definition)
      explicit(d.indexes).forEach((idx, i) => {
        if (!same(idx, byId(base.indexes, idx._id))) statements.push(definitions.indexes[i])
      })
    } else {
      rebuild = true
      const keep = d.columns.filter((c) => original(c._id))
      if (!keep.length) throw Error('请保留至少一个原字段，避免丢失整表数据')
      const dependencies = rows(
        db,
        "SELECT name,sql FROM sqlite_master WHERE type IN ('view','trigger') AND tbl_name<>?",
        old
      ).filter((o) => lower(o.sql || '').includes(lower(old)))
      if (dependencies.length)
        throw Error('重建会影响视图或触发器，请先处理依赖 · ' + dependencies.map((o) => o.name).join('、'))
      if (
        current.triggers.length &&
        (renamed.length || old !== d.tableName || keep.length !== base.columns.length)
      )
        throw Error('请单独执行改名，删除字段前请先处理相关触发器')
      if (
        renamed.length &&
        rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name<>?", old).some((t) =>
          rows(db, 'SELECT * FROM pragma_foreign_key_list(?)', t.name).some((f) => lower(f.table) === lower(old))
        )
      )
        throw Error('其他表通过外键引用当前表，请先单独保存字段改名')
      const temp = '__nexora_design_' + d.tableName
      const source = keep.map((c) => quote(original(c._id).name)),
        target = keep.map((c) => quote(c.name))
      const hasIntegerPk = (cols) =>
        cols.filter((c) => c.primaryKey).length === 1 && cols.some((c) => c.primaryKey && c.type === 'INTEGER')
      if (!hasIntegerPk(base.columns) && !hasIntegerPk(d.columns)) {
        const rowid = ['rowid', '_rowid_', 'oid'].find(
          (n) => ![...base.columns, ...d.columns].some((c) => lower(c.name) === n)
        )
        if (rowid) {
          target.unshift(rowid)
          source.unshift(rowid)
        }
      }
      const oldSequence =
        base.columns.some((c) => c.autoIncrement) && d.columns.some((c) => c.autoIncrement)
          ? rows(db, 'SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name=?', old)[0]?.seq
          : null
      statements.push(
        ddl(d, 'SQLite', null, null, temp).create,
        'INSERT INTO ' +
          quote(temp) +
          ' (' +
          target.join(', ') +
          ') SELECT ' +
          source.join(', ') +
          ' FROM ' +
          name,
        'DROP TABLE ' + name,
        'ALTER TABLE ' + quote(temp) + ' RENAME TO ' + name,
        ...definitions.indexes,
        ...current.triggers
      )
      if (oldSequence && /^\d+$/.test(oldSequence))
        statements.push(
          'UPDATE sqlite_sequence SET seq=max(seq, ' +
            oldSequence +
            ") WHERE name='" +
            d.tableName.replaceAll("'", "''") +
            "'"
        )
    }
  }
  const sql = statements.length ? statements.join(';\n\n') + ';' : '-- 只更新本次模拟会话的备注与表选项'
  return { statements, sql, rebuild }
}
export function designerApi(dbFor, lookup) {
  const get = (i) => dbFor(i.connectionId, i.databaseName)
  return {
    getDefinition(id, database, name) {
      const { design: d } = inspect(dbFor(id, database), name)
      const column = (id) => byId(d.columns, id)?.name
      return {
        ...d,
        columns: d.columns.map((c) => ({
          ...c,
          typeDefinition: typeText(c),
          originalName: c.name,
          defaultValue: c.mode === 'none' ? undefined : c.mode === 'text' ? c.defaultValue : defaultText(c)
        })),
        indexes: d.indexes.map((i) => ({ ...i, columns: i.columns.map(column) })),
        foreignKeys: d.foreignKeys.map((f) => ({
          ...f,
          name: f.name || 'fk_' + name + '_' + f._id,
          column: column(f.columns[0]),
          referencedColumn: f.referencedColumns[0],
          columns: f.columns.map(column)
        }))
      }
    },
    getDesign(id, database, name) {
      return inspect(dbFor(id, database), name)
    },
    planDesign(input) {
      const db = get(input)
      const { sql, rebuild } = plan(db, input, lookup(input.connectionId).engine)
      const count =
        rebuild && input.currentTableName
          ? rows(db, 'SELECT count(*) AS n FROM ' + quote(input.currentTableName))[0].n
          : 0
      return { sql, rebuild, count }
    },
    applyDesign(input) {
      const db = get(input)
      const connection = lookup(input.connectionId)
      if (connection.environment === 'production' && !input.acknowledged) throw Error('生产环境需要再次确认')
      const { statements, sql, rebuild } = plan(db, input, connection.engine)
      if (sql !== input.sql) throw Error('变更方案已更新，请重新预览')
      const d = input.draft
      const enabled = rows(db, 'PRAGMA foreign_keys')[0].foreign_keys
      // Disable cascading actions during the swap only. Check *all* inbound and outbound keys before release.
      if (rebuild && enabled) db.run('PRAGMA foreign_keys=OFF')
      try {
        if (rebuild && rows(db, 'PRAGMA foreign_keys')[0].foreign_keys)
          throw Error('当前事务中无法安全重建，请先结束事务')
        atomic(db, () => {
          for (const statement of statements) db.run(statement)
          if (statements.length && rows(db, 'PRAGMA foreign_key_check').length)
            throw Error('存在外键冲突，已撤销本次变更')
          if (!inspect(db, d.tableName).design.columns.length) throw Error('未读取到保存后的字段')
        })
      } catch (error) {
        throw Error(
          error.message
            .replace('UNIQUE constraint failed:', '已有重复值，无法建立唯一约束 ·')
            .replace('NOT NULL constraint failed:', '存在空值，无法设置为非空 ·')
            .replace('datatype mismatch', '字段类型不兼容')
            .replace('foreign key mismatch', '外键与引用字段不匹配')
            .replace(/index (.+) already exists/, '索引名称已被占用 · $1')
            .replaceAll('__nexora_design_' + d.tableName, d.tableName)
        )
      } finally {
        if (rebuild && enabled) db.run('PRAGMA foreign_keys=ON')
      }
      if (!annotations.has(db)) annotations.set(db, new Map())
      const notes = annotations.get(db)
      notes.delete(input.currentTableName)
      notes.set(d.tableName, {
        sql: schema(db, d.tableName).find((o) => o.type === 'table').sql,
        comment: d.tableComment,
        comments: new Map(d.columns.map((c) => [c.name, c.comment])),
        autoTypes: new Map(d.columns.filter((c) => c.autoIncrement).map((c) => [c.name, c.type])),
        options: Object.fromEntries(Object.keys(options).map((k) => [k, d[k]]))
      })
      return inspect(db, d.tableName)
    }
  }
}
