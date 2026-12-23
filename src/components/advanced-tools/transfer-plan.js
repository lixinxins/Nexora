export function updateSelection(selected, rows, mode) {
  const next = new Set(selected)
  for (const { name } of rows) {
    if (mode === 'clear' || (mode === 'invert' && next.has(name))) next.delete(name)
    else next.add(name)
  }
  return next
}

export function buildPairs(source, target, selected, mapping, sameDatabase) {
  const sources = new Set(source.map((t) => t.name))
  const targets = new Set(target.map((t) => t.name))
  return [...selected].map((sourceTable) => {
    const explicit = selected.size === 1 && mapping?.source === sourceTable && mapping.target
    const targetTable = explicit || sourceTable
    let error = ''
    if (!sources.has(sourceTable)) error = '源表已不存在'
    else if (sameDatabase && sourceTable === targetTable) error = '源表和目标表不能相同'
    else if (explicit && !targets.has(targetTable)) error = '目标表已不存在'
    return { sourceTable, targetTable, action: targets.has(targetTable) ? 'transfer' : 'create', error }
  })
}

export async function checkPairs(pairs, read, report) {
  let cursor = 0
  let completed = 0
  async function worker() {
    while (cursor < pairs.length) {
      const pair = pairs[cursor++]
      try {
        if (pair.error) continue
        const src = await read('source', pair.sourceTable)
        const names = src.columns.filter((c) => !c.generated).map((c) => c.name)
        if (!names.length) pair.error = '源表没有可复制字段'
        else if (pair.action === 'rebuild') {
          const dst = await read('target', pair.targetTable)
          if (dst.isView) pair.error = '目标对象为视图'
        } else if (pair.action === 'transfer') {
          const dst = await read('target', pair.targetTable)
          const writable = new Set(dst.columns.filter((c) => !c.generated).map((c) => c.name))
          const missing = names.filter((name) => !writable.has(name))
          if (dst.isView) pair.error = '目标对象为视图'
          else if (missing.length) pair.error = '缺少可写字段：' + missing.join('、')
        }
      } catch (err) {
        pair.error = err.message || '读取表结构失败'
      } finally {
        report(++completed)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pairs.length) }, worker))
}

export function remainingTables(pairs, progress) {
  const skipped = new Set(progress.skipped)
  return new Set(
    pairs
      .filter((p, index) => index >= progress.completedTables || skipped.has(p.sourceTable))
      .map((p) => p.sourceTable)
  )
}
