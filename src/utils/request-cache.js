// Keep only the newest request per key. Invalidated reads may finish for their
// original callers, but cannot repopulate a cache after a write or refresh.
const cache = new Map()
const inFlight = new Map()
export async function cachedRequest(key, fetcher, { ttlMs = 0, force = false } = {}) {
  if (!force) {
    if (inFlight.has(key)) return inFlight.get(key)
    const hit = cache.get(key)
    if (ttlMs > 0 && hit?.expiresAt > Date.now()) return hit.value
  }
  cache.delete(key)
  const pending = Promise.resolve().then(fetcher)
  inFlight.set(key, pending)
  try {
    const value = await pending
    if (inFlight.get(key) === pending && ttlMs > 0 && value?.success !== false) {
      cache.set(key, { value, expiresAt: Date.now() + ttlMs })
    }
    return value
  } finally {
    if (inFlight.get(key) === pending) inFlight.delete(key)
  }
}
export function invalidateCache(key) {
  cache.delete(key)
  inFlight.delete(key)
}
export function invalidateCachePrefix(prefix) {
  for (const map of [cache, inFlight]) for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key)
}
export const requestCacheSize = () => cache.size
export function clearRequestCache() {
  cache.clear()
  inFlight.clear()
}
