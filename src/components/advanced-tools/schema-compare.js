const clean = (value) => JSON.stringify(value, (key, v) => (key === '_id' ? undefined : v), 2)
function objects(snapshot) {
  const result = new Map()
  const add = (kind, table, name, value, error) => {
    const id = JSON.stringify([kind, table, name])
    result.set(id, { id, kind, table, name, value, error })
  }
  for (const t of snapshot.tables) {
    const { tableName, columns, indexes, foreignKeys, ddl, stamp, ...opts } = t
    const names = new Map(columns.map((c) => [c._id, c.name]))
    add('表', tableName, '属性', clean(opts))
    columns.forEach((c, n) => add('字段', tableName, c.name, clean({ ...c, position: n + 1 })))
    for (const [kind, items] of [
      ['索引', indexes],
      ['外键', foreignKeys]
    ]) {
      for (const item of items)
        add(
          kind,
          tableName,
          item.name,
          clean({
            ...item,
            columns: item.columns.map((id) => names.get(id)),
            desc: item.desc?.map((id) => names.get(id))
          }),
          item.columns.some((id) => !names.has(id)) ? '表达式索引需手动核对' : ''
        )
    }
  }
  for (const obj of snapshot.objects) {
    add(
      { procedure: '存储过程', function: '函数', view: '视图', trigger: '触发器' }[obj.kind],
      '',
      obj.name,
      obj.sql,
      obj.error
    )
  }
  return result
}
export function schemaRows(a, b) {
  const left = objects(a),
    right = objects(b)
  return [...new Set([...left.keys(), ...right.keys()])].map((key) => {
    const x = left.get(key),
      y = right.get(key)
    const { kind, table, name } = x || y
    return {
      key,
      kind,
      table,
      name: [table, name].filter(Boolean).join('.'),
      source: x?.error || x?.value,
      target: y?.error || y?.value,
      status:
        x?.error || y?.error
          ? 'unknown'
          : !x
            ? 'target'
            : !y
              ? 'source'
              : x.value === y.value
                ? 'same'
                : 'changed'
    }
  })
}
