import { useEffect, useMemo, useState } from 'react'
import { backend, isMock } from '@/services/backend'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { catalogRows, catalogColumns, filterOptions, objectLabel, searchRows, sortRows } from './model'

export function useCatalog(connection, database, schemaName, active) {
  const { engine, id, queryDriver } = connection
  const object = objectLabel(engine)
  const native = object !== '表'
  const [meta, setMeta] = useState({})
  const [version, setVersion] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [exact, setExact] = useState(new Map())
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState('all')
  const [filter, setFilter] = useState('all')
  const [threshold, setThreshold] = useState(100)
  const [sort, setSort] = useState({ key: 'name', direction: 1 })
  const target = useMemo(() => ({ connectionId: id, databaseName: database.name, schemaName }), [id, database.name, schemaName])
  const scope = schemaName || (engine === 'SQLite' ? 'main' : ['PostgreSQL','人大金仓'].includes(engine) ? 'public' : database.name)
  const columns = useMemo(() => catalogColumns(engine, queryDriver), [engine, queryDriver])
  const keys = useMemo(() => new Set(columns.map(c => c.key)), [columns])
  const storage = 'nexora:catalog:2:' + engine
  const [layout, setLayout] = useState(() => {
    try { return JSON.parse(localStorage.getItem(storage)) || {} } catch { return {} }
  })
  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.setItem(storage, JSON.stringify(layout)) } catch { /* private browsing */ }
    }, 180)
    return () => clearTimeout(timer)
  }, [storage, layout])
  const visible = columns.filter(c => c.key === 'name' || (layout.show?.[c.key] ?? !c.optional))
    .map(c => ({ ...c, width: layout.widths?.[c.key] ?? c.width }))
  function toggle(key, checked) {
    setLayout(prev => ({ ...prev, show: { ...prev.show, [key]: checked } }))
    if (!checked && sort.key === key) setSort({ key: 'name', direction: 1 })
  }
  function resize(key, px) {
    setLayout(prev => ({ ...prev, widths: { ...prev.widths, [key]: px } }))
  }
  async function refresh() {
    setRefreshing(true)
    try {
      await useConnectionStore.getState().actions.refreshDatabase(id, database.name)
      setVersion(v => v + 1)
    } finally { setRefreshing(false) }
  }
  useEffect(() => {
    if (!active || refreshing) return
    let live = true
    setExact(new Map())
    if (!connection.open) {
      setMeta({ error: '连接已断开' })
      return
    }
    if (native || isMock) {
      setMeta({ local: true })
      return
    }
    setMeta({ loading: true })
    backend.tables.statistics(target).then(result => {
      if (live) setMeta(result.success ? { ...result, error: [result.statsError,result.columnError,result.relationError].filter(Boolean).join(' · '), time: new Date().toLocaleTimeString('zh-CN') }
        : { error: result.message || '统计读取失败' })
    }).catch(error => { if (live) setMeta({ error: error.message }) })
    return () => { live = false }
  }, [target, version, engine, active, refreshing, connection.open, native])
  const rows = useMemo(() => native
    ? database.tables.map(table => ({ name: table.name, table, fields: [] }))
    : catalogRows(database.tables, meta, exact, queryDriver, scope),
    [database.tables, meta, exact, queryDriver, scope, native])
  const searched = useMemo(() => searchRows(rows, search, mode), [rows, search, mode])
  const filters = useMemo(() => filterOptions(searched, keys, threshold), [searched, keys, threshold])
  const sorted = useMemo(() => sortRows(searched.filter((filters.find(f => f.id === filter) || filters[0]).test),
    sort.key, sort.direction), [searched, filter, filters, sort])
  return { object, native, columns, keys, visible, resize, toggle, reset: () => { setLayout({}); setSort({ key:'name', direction:1 }) }, target, rows,
    sorted, sort, setSort, search, setSearch, mode, setMode, filters, filter, setFilter, threshold, setThreshold,
    refresh, refreshing, meta, version, setExact, reloadStats: () => setVersion(v => v + 1) }
}

export function startResize(event, width, update, min = 62, max = 640, direction = 1) {
  event.preventDefault()
  event.stopPropagation()
  const handle = event.currentTarget
  const start = event.clientX
  handle.setPointerCapture(event.pointerId)
  handle.onpointermove = e => update(Math.min(max, Math.max(min, width + (e.clientX - start) * direction)))
  handle.onlostpointercapture = () => { handle.onpointermove = null; handle.onlostpointercapture = null }
}
