import { useEffect, useMemo, useState } from 'react'
import { usePreference } from '../../stores/usePreferences'
import { LS_KEYS } from '../../utils/localStorage-keys'
import { textOf } from './values'

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') || {}
  } catch {
    return {}
  }
}
function measure(s, size) {
  const text = String(s).slice(0, 90)
  return Math.ceil((text.length + text.replace(/[\x00-\xff]/g, '').length) * size * 0.61)
}
function preferred(f) {
  const type = f.type || ''
  if (f.primary || /(^|_)id$/i.test(f.name)) return 90
  if (/bool/i.test(type)) return 90
  if (/timestamp|datetime/i.test(type)) return 190
  if (/date|time/i.test(type)) return 132
  if (/uuid/i.test(type)) return 306
  if (/json|blob|xml/i.test(type)) return 268
  if (/amount|price|money|total/i.test(f.name) || /double|float|real|decimal/i.test(type)) return 136
  if (/int/i.test(type) || /status/i.test(f.name)) return 102
  if (/name|phone/i.test(f.name)) return 144
  return 178
}
export function useTableLayout(page) {
  const { connectionId, databaseName, tableName, schemaName, fields, rows } = page
  const key =
    LS_KEYS.TABLE_COLUMN_WIDTHS_PREFIX +
    connectionId +
    ':' +
    databaseName +
    ':' +
    (schemaName || '') +
    ':' +
    tableName
  const remember = usePreference('rememberWidths')
  const auto = usePreference('autoWidth')
  const types = usePreference('columnTypes')
  const comments = usePreference('columnComments')
  const size = usePreference('gridSize')
  const [manual, setManual] = useState(() => (remember ? load(key) : {}))
  const [order, setOrder] = useState(null)
  const [pin, setPin] = useState(null)
  const [fill, setFill] = useState(false)
  const names = useMemo(() => fields.map((f) => f.name), [fields])
  const visible = useMemo(() => {
    const list = order ? order.map((n) => names.indexOf(n)).filter((i) => i >= 0) : []
    if (!list.length) return names.map((_, i) => i)
    return list
  }, [names, order])
  useEffect(() => {
    if (remember)
      try {
        localStorage.setItem(key, JSON.stringify(manual))
      } catch {
        /* session only */
      }
  }, [manual, key, remember])
  const widths = useMemo(
    () =>
      fields.map((f, c) => {
        const min = preferred(f)
        const values = rows.slice(0, 80).map((r) => measure(textOf(r[c]), size))
        return Math.min(360, Math.max(min, measure(f.name, size) + 48, auto ? Math.max(0, ...values) + 28 : 0))
      }),
    [fields, rows, auto, size]
  )
  const width = (c) => (Number.isFinite(manual[names[c]]) ? manual[names[c]] : widths[c])
  function resize(e, name) {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const th = e.currentTarget.closest('th')
    const table = th?.closest('table')
    const index = th?.parentElement ? [...th.parentElement.children].indexOf(th) : -1
    // 拖拽期间直接改 col 宽度，避免逐像素触发整表重渲染
    const col = index > 0 ? table?.querySelector(`colgroup col:nth-child(${index + 1})`) : null
    const startWidth = th?.offsetWidth || 0
    let next = startWidth
    const move = (ev) => {
      next = Math.max(64, startWidth + ev.clientX - startX)
      if (col) col.style.width = next + 'px'
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      if (next !== startWidth) setManual((map) => ({ ...map, [name]: next }))
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  function fit(c) {
    if (c == null) {
      setManual({})
      setFill(false)
      return
    }
    const value = Math.min(600, Math.max(widths[c], ...rows.map((r) => measure(textOf(r[c]), size) + 28)))
    setManual((m) => ({ ...m, [names[c]]: value }))
  }
  function columns(ids) {
    setOrder(ids?.map((i) => names[i]) || null)
    if (!ids || names[ids[0]] !== pin) setPin(null)
  }
  function freeze(c) {
    if (pin === names[c]) return setPin(null)
    setOrder([c, ...visible.filter((i) => i !== c)].map((i) => names[i]))
    setPin(names[c])
  }
  const metadata = (c) => [types && fields[c].type, comments && fields[c].comment].filter(Boolean).join(' · ')
  return {
    names,
    visible,
    width,
    fit,
    resize,
    metadata,
    size,
    columns,
    freeze,
    pin,
    frozen: !!pin && pin === names[visible[0]],
    fill,
    setFill,
    key
  }
}
