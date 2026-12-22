export function stats(list, history, range = '7d') {
  const dbs = list.filter((c) => !['SSH', 'RDP'].includes(c.engine))
  const live = dbs.filter((c) => c.open)
  const databases = live.flatMap((c) => c.databases)
  const tableCount = databases.reduce((sum, d) => sum + d.tables.length, 0)
  const today = history.filter((q) => q.date === new Date().toDateString())
  const ok = today.filter((q) => q.success).length
  const days = parseInt(range)
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date()
    d.setDate(d.getDate() - days + i + 1)
    return d
  })
  return {
    activeConnections: live.length,
    savedDatabaseConnections: dbs.length,
    todayQueryCount: today.length,
    todaySuccessfulQueryCount: ok,
    databaseCount: databases.length,
    tableCount,
    dataObjectCount: tableCount,
    dataBytes: null,
    healthScore: today.length ? Math.round((ok / today.length) * 100) : 0,
    healthStatus: '本地模拟',
    healthSummary: '统计来自当前会话的示例库。',
    averageLatencyMs: null,
    failedQueryRate: today.length ? 1 - ok / today.length : 0,
    trend: {
      range,
      label: '最近 ' + days + ' 天',
      subtitle: '当前会话',
      points: dates.map((d) => history.filter((q) => q.date === d.toDateString()).length),
      labels: dates.map((d) => d.getMonth() + 1 + '/' + d.getDate())
    },
    recentQueries: history.slice(0, 6),
    connectionSummaries: dbs.map(({ id, name, engine, defaultDatabase, color, open }) => ({
      id,
      name,
      engine,
      database: defaultDatabase,
      latency: '模拟',
      color,
      open
    })),
    updatedAt: new Date().toISOString()
  }
}
