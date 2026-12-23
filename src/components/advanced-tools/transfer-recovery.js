function pathOf(config) {
  return JSON.stringify([config?.source, config?.target].map((db) =>
    [db?.connectionId, db?.databaseName, db?.schemaName || '']))
}

export function recoveryBlocks(jobs) {
  const latest = new Map()
  const blocked = new Map()
  for (const r of jobs) {
    if (r.mode !== 'transfer') continue
    const path = pathOf(r.config)
    if (!latest.has(path)) latest.set(path, new Map())
    const targets = latest.get(path)
    for (const table of r.committed || []) targets.set(table, Math.max(targets.get(table) || 0, r.started))
  }
  for (const r of jobs) {
    if (r.mode !== 'transfer' || !r.remaining?.length) continue
    if (r.resumedBy) {
      blocked.set(r.id, '已续传，请查看后续任务')
      continue
    }
    const targets = latest.get(pathOf(r.config))
    const { scope, targetName, target, renames } = r.config || {}
    const overlap = r.remaining.filter((name) => {
      const dest = scope === 'single' ? targetName?.trim() || target?.tableName || name : renames?.[name] || name
      return targets.get(dest) > r.started
    })
    if (overlap.length) blocked.set(r.id, '后续任务已提交其中 ' + overlap.length + ' 张表，请使用最新记录')
  }
  return blocked
}

export function resumeConfig(r) {
  const config = r.config
  const single = config.scope === 'single'
  const recovery = {
    resumeId: r.id,
    committed: r.committed || [],
    skipped: r.skipped || [],
    remaining: r.remaining,
    message: r.message,
    createdOnly: r.createdOnly,
    checkpoint: r.checkpoint,
    missingOnly: r.missingOnly || [],
    uncertain: r.uncertain || (r.status === 'interrupted' && r.currentTable)
  }
  if (!single && !r.emptyStructureChecked && config.content === 'both' && recovery.skipped.length) {
    const sourceOf = new Map(Object.entries(config.renames || {}).map(([from, to]) => [to, from]))
    recovery.missingOnly = recovery.skipped.map((name) => sourceOf.get(name) ?? name)
    recovery.skipped = []
    recovery.remaining = [...new Set([...r.remaining, ...recovery.missingOnly])]
  }
  return { ...config, ...(single ? {} : { scope: 'multi', selected: recovery.remaining }), recovery }
}
