// Keep draft callbacks outside persisted workspace state. Defer discards until every tab agrees.
const guards = new Map()
export function registerTableGuard(id, connectionId, check) {
  guards.set(id, { connectionId, check })
  return () => guards.delete(id)
}
export async function approveTableLeave({ ids, connectionId, disconnect = false } = {}) {
  const discards = []
  for (const [id, guard] of [...guards]) {
    if (ids && !ids.includes(id)) continue
    if (connectionId != null && guard.connectionId !== connectionId) continue
    const decision = await guard.check()
    if (!decision) return false
    if (typeof decision === 'function') discards.push(decision)
  }
  if (disconnect)
    return () => {
      for (const discard of discards) discard()
    }
  return true
}
