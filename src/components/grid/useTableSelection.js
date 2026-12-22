import { useState, useRef, useEffect, useMemo } from 'react'
import { spreadsheetText } from '../query/utils/result-data'
import { usePreference } from '../../stores/usePreferences'
import { useToast } from '../../contexts/ToastContext'
import { textOf } from './values'

function parsePaste(text) {
  const rows = [[]]
  let quoted = false,
    value = ''
  const input = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  for (let i = 0; i < input.length; i++) {
    const c = input[i]
    if (c === '"' && (!value || quoted)) {
      if (quoted && input[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === '\t' || c === '\n')) {
      rows.at(-1).push(value)
      value = ''
      if (c === '\n') rows.push([])
    } else value += c
  }
  rows.at(-1).push(value)
  return rows
}
export function useTableSelection(model, layout, indexes, scroll, copy, edit, active) {
  const { cell, applyCells, materialize, drafts } = model
  const { names, visible, width } = layout
  const { showToast } = useToast()
  const [checked, setChecked] = useState(new Set())
  const [area, setArea] = useState(null)
  const [editing, setEditing] = useState(null)
  const anchor = useRef(null)
  const dragging = useRef(false)
  const copyHeader = usePreference('copyHeader')
  const rowHeight = usePreference('rowHeight')
  const point = area?.end
  const row = point?.i
  const col = point?.c
  const ids = checked.size ? indexes.filter((i) => checked.has(i)) : row != null ? [row] : []
  const range = (values, start, end) => {
    const a = values.indexOf(start),
      b = values.indexOf(end)
    return a < 0 || b < 0 ? [] : values.slice(Math.min(a, b), Math.max(a, b) + 1)
  }
  const rows = area ? range(indexes, area.start.i, row) : []
  const cols = area ? range(visible, area.start.c, col) : []
  const inside = (i, c) => rows.includes(i) && cols.includes(c)
  const stats = useMemo(() => {
    if (!area || rows.length * cols.length < 2) return null
    let sum = 0,
      count = 0,
      min = Infinity,
      max = -Infinity
    for (const i of rows)
      for (const c of cols) {
        const v = cell(i, c)
        if (typeof v !== 'number' || !Number.isFinite(v)) continue
        sum += v
        count++
        min = Math.min(min, v)
        max = Math.max(max, v)
      }
    const fmt = (v) => Number(v.toPrecision(12)).toLocaleString('zh-CN', { maximumSignificantDigits: 12 })
    return (
      '选区 ' +
      rows.length * cols.length +
      ' 格' +
      (count
        ? ' · 合计 ' + fmt(sum) + ' · 平均 ' + fmt(sum / count) + ' · 最小 ' + fmt(min) + ' · 最大 ' + fmt(max)
        : '')
    )
  }, [area, indexes, visible, drafts])
  function clear() {
    setChecked(new Set())
    setArea(null)
    setEditing(null)
    anchor.current = null
  }
  useEffect(() => {
    const stop = () => {
      dragging.current = false
    }
    window.addEventListener('mouseup', stop)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('mouseup', stop)
      window.removeEventListener('blur', stop)
    }
  }, [])
  useEffect(() => {
    if (!active) dragging.current = false
  }, [active])
  function select(i, yes, e) {
    const next = new Set(checked)
    const list = e.shiftKey && anchor.current != null ? range(indexes, anchor.current, i) : [i]
    for (const key of list)
      if (yes) next.add(key)
      else next.delete(key)
    setChecked(next)
    scroll.current?.focus({ preventScroll: true })
    anchor.current = i
    setArea(null)
    setEditing(null)
  }
  function focus(i, c = visible[0], extend = false, reveal = false) {
    if (i == null || c == null) return
    const p = { i, c }
    setArea((current) => ({ start: extend && current ? current.start : p, end: p }))
    setEditing(null)
    if (!extend) setChecked(new Set())
    const grid = scroll.current
    grid?.focus({ preventScroll: true })
    if (reveal && grid) {
      const top = indexes.indexOf(i) * rowHeight
      const left = visible.slice(0, visible.indexOf(c)).reduce((n, col) => n + width(col), 0)
      if (top < grid.scrollTop) grid.scrollTop = top
      else if (top + rowHeight + 52 > grid.scrollTop + grid.clientHeight)
        grid.scrollTop = Math.max(0, top + rowHeight + 52 - grid.clientHeight)
      const pinned = layout.frozen ? width(visible[0]) : 0
      if (left < grid.scrollLeft + pinned) grid.scrollLeft = Math.max(0, left - pinned)
      else if (left + width(c) + 74 > grid.scrollLeft + grid.clientWidth)
        grid.scrollLeft = left + width(c) + 74 - grid.clientWidth
    }
  }
  function pointer(e, i, c) {
    if (e.button !== 0 || e.target.closest('input,button,textarea,select')) return
    if (e.metaKey || e.ctrlKey) return select(i, !checked.has(i), e)
    e.preventDefault()
    focus(i, c, e.shiftKey)
    dragging.current = true
  }
  function enter(e, i, c) {
    if (dragging.current && e.buttons & 1) focus(i, c, true)
  }
  async function copyRows(list, columns = visible, header = copyHeader) {
    try {
      const values = await materialize(list, columns)
      if (!header && values.length === 1 && columns.length === 1) return await copy(textOf(values[0][0]))
      if (header) values.unshift(columns.map((c) => names[c]))
      await copy(spreadsheetText(values))
    } catch (e) {
      showToast('error', e.message)
    }
  }
  function paste(text, i = row, c = col) {
    if (i == null || c == null || model.busy) return
    const matrix = parsePaste(text),
      changes = []
    if (matrix.length === 1 && matrix[0].length === 1 && inside(i, c)) {
      for (const r of rows) for (const j of cols) changes.push([r, j, matrix[0][0]])
    } else {
      const startRow = indexes.indexOf(inside(i, c) ? rows[0] : i)
      const startColumn = visible.indexOf(inside(i, c) ? cols[0] : c)
      for (const [y, values] of matrix.entries())
        for (const [x, value] of values.entries()) {
          const r = indexes[startRow + y],
            j = visible[startColumn + x]
          if (r == null || j == null) return showToast('error', '粘贴区域超出了当前页或可见字段范围')
          changes.push([r, j, value])
        }
    }
    applyCells(changes)
  }
  function keydown(e) {
    if (e.target.closest('input:not([type=checkbox]),button,textarea,select') || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') return clear()
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      if (checked.size) void copyRows(ids)
      else if (rows.length && cols.length) void copyRows(rows, cols, false)
      return
    }
    if (e.key === 'Enter' || e.key === 'F2') {
      if (point) {
        e.preventDefault()
        edit(row, col)
      }
      return
    }
    const delta = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]
    if (!delta) return
    e.preventDefault()
    const next = (values, key, d) => values[Math.min(values.length - 1, Math.max(0, values.indexOf(key) + d))]
    focus(next(indexes, row, delta[0]), next(visible, col, delta[1]), e.shiftKey, true)
  }
  function onPaste(e) {
    if (e.target.closest('input,textarea')) return
    e.preventDefault()
    paste(e.clipboardData.getData('text/plain'))
  }
  return {
    ids,
    row,
    col,
    area,
    rows,
    cols,
    checked,
    stats,
    inside,
    editing,
    setEditing,
    focus,
    clear,
    select,
    selectAll: (yes) => {
      setChecked(new Set(yes ? indexes : []))
      scroll.current?.focus({ preventScroll: true })
      setArea(null)
      setEditing(null)
    },
    pointer,
    enter,
    copyRows,
    paste,
    keydown,
    onPaste,
    rowHeight
  }
}
