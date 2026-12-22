import { useEffect, useState, useRef, useLayoutEffect, useMemo } from 'react'
import { backend } from '@/services/backend'
import { getPreference } from '../../stores/usePreferences'
import { useTableDataTabsStore } from '../../stores/tabs/useTableDataTabs'
import { registerTableGuard } from '../../utils/table-guards'
import { useToast } from '../../contexts/ToastContext'
import { useSaveShortcut } from '../../hooks/useSaveShortcut'
import { invalidateTableDataCache } from '../../utils/table-data-cache'
import { isLongText, reviewText, saveChanges } from './text-save'
import { textOf, validate } from './values'

const api = backend.tables
export const blankPage = { fields: [], rows: [], offset: 0, total: null, sort: [], limit: 100 }
export function useTablePage({
  tabId,
  connection,
  database,
  table,
  active,
  revision,
  ask,
  request,
  paused,
  initialFilter
}) {
  const { showToast } = useToast()
  const target = {
    connectionId: connection.id,
    databaseName: database.name,
    tableName: table.name,
    schemaName: table.schemaName
  }
  const [page, setPage] = useState({
    ...blankPage,
    limit: getPreference('pageSize'),
    ...target,
    filter: initialFilter
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [saveProgress, setSaveProgress] = useState(null)
  const saving = !!saveProgress
  const [stale, setStale] = useState(false)
  const [drafts, setDrafts] = useState(new Map())
  const [unlocked, setUnlocked] = useState(false)
  const [auto, setAuto] = useState(() => getPreference('refreshSeconds'))
  const ticket = useRef(0)
  const pageToken = useRef(null)
  const gate = useRef(false)
  const dirty = drafts.size > 0
  const busy = loading || saving
  const production = connection.environment === 'production'
  const locked = production && !unlocked
  const blocked = !connection.open
    ? '连接已断开'
    : stale
      ? '数据已过期，请刷新'
      : table.isView || page.view
        ? connection.queryDriver ? '表格只读，可在查询编辑器中执行命令' : '只读视图'
        : locked
          ? '生产环境只读'
          : ''
  const keys = useMemo(() => page.fields.flatMap((f, i) => (f.primary ? [i] : [])), [page.fields])
  const editable = !blocked && !!page.token && keys.length > 0
  const canInsert = !blocked && !!page.token
  const reason = blocked || (!page.token || editable ? '' : '没有主键，仅允许新增')
  const counts = { add: 0, update: 0, remove: 0 }
  for (const [i, d] of drafts) counts[i < 0 ? 'add' : d.deleted ? 'remove' : 'update']++
  const summary = '新增 ' + counts.add + ' · 修改 ' + counts.update + ' · 删除 ' + counts.remove
  const dirtyRef = useRef(drafts)
  function isCurrent() {
    return page.token === pageToken.current && dirtyRef.current === drafts && !gate.current
  }
  function stage(next) {
    setError('')
    dirtyRef.current = next
    setDrafts(next)
    useTableDataTabsStore.getState().setDataTabDirty(tabId, !!next.size)
  }
  function reset() {
    stage(new Map())
  }
  function cell(i, c) {
    const changes = drafts.get(i)?.changes
    return changes && Object.hasOwn(changes, c) ? changes[c] : page.rows[i]?.[c]
  }
  function canChangeRow(i) {
    return i < 0 ? canInsert : editable && keys.every((c) => page.rows[i]?.[c] != null)
  }
  function canEdit(i, c) {
    const f = page.fields[c]
    return !!f && !busy && !drafts.get(i)?.deleted && !f.generated && canChangeRow(i) && (i < 0 || !f.primary)
  }
  function applyCells(list) {
    if (!isCurrent()) return showToast('error', '页面已变化，请重新编辑')
    const next = new Map(dirtyRef.current)
    for (const [i, c, value] of list) {
      if (!canEdit(i, c)) {
        showToast('error', '选区含只读字段或待删除记录，本次操作已取消')
        return
      }
      const changes = { ...next.get(i)?.changes }
      const original = page.rows[i]?.[c]
      if (
        value === undefined ||
        Object.is(value, original) ||
        (['bigint', 'number'].includes(typeof original) && String(original) === value)
      )
        delete changes[c]
      else changes[c] = value
      if (i >= 0 && !Object.keys(changes).length) next.delete(i)
      else next.set(i, { changes, add: i < 0 })
    }
    stage(next)
  }
  function loadParams(patch = {}) {
    const { offset, limit, sort, filter, search } = page
    return { ...target, offset, limit, sort, filter, search, ...patch }
  }
  async function load(patch = {}, background = false) {
    if (dirtyRef.current.size) return
    const seq = ++ticket.current
    const input = loadParams(patch)
    setLoading(true)
    if (!background) setError('')
    try {
      let next = await api.browse({ ...input, compactText: true })
      if (next.success && input.offset && !next.rows.length && seq === ticket.current) {
        void api.releasePage(next.token)
        const response = await api.countPage(input)
        if (!response.success) throw Error(response.message)
        input.offset = Math.max(0, Math.ceil(response.total / input.limit) - 1) * input.limit
        delete input.after
        next = await api.browse({ ...input, compactText: true })
      }
      if (!next.success) throw Error(next.message)
      if (seq !== ticket.current || dirtyRef.current.size) {
        void api.releasePage(next.token)
        return
      }
      if (pageToken.current) void api.releasePage(pageToken.current)
      pageToken.current = next.token
      const fields = next.fields.map((f) => {
        const original = table.columns?.find((c) => c.name === f.name)
        const comment = original?.comment
        const hint = [
          f.name + ' · ' + (f.type || '未声明类型'),
          comment,
          f.primary ? '主键' : '',
          f.nullable ? '允许空值' : '不能为空',
          f.defaultSql != null ? '默认值 ' + f.defaultSql : '',
          f.ref ? '关联 ' + f.ref.table + '.' + f.ref.column : '',
          f.indexes.length ? '索引 ' + f.indexes.join('、') : '',
          f.generated ? '计算字段' : ''
        ]
          .filter(Boolean)
          .join('\n')
        return { ...f, comment, hint }
      })
      setPage({ ...input, ...next, fields })
      setStale(false)
      setError('')
      return true
    } catch (e) {
      if (seq === ticket.current) {
        setError(e.message)
        setAuto(0)
      }
    } finally {
      if (seq === ticket.current) setLoading(false)
    }
  }
  function stop() {
    ticket.current++
    setLoading(false)
    setAuto(0)
    showToast('info', '已停止接收本次加载结果')
  }
  useEffect(
    () => () => {
      ticket.current++
      if (pageToken.current) void api.releasePage(pageToken.current)
      pageToken.current = null
    },
    []
  )
  useEffect(() => {
    setUnlocked(false)
    if (connection.open) {
      const fields = table.columns?.map((c) => c.name)
      // A structural edit can invalidate a sort or a filter saved in a still-open data tab.
      const valid = (name) => !fields?.length || fields.includes(name)
      const invalidFilter = page.filter?.filters.some((f) => !valid(f.column))
      const invalidSearch = page.search?.column && !valid(page.search.column)
      const sort = page.sort.filter((s) => valid(s.name))
      if (invalidFilter || invalidSearch || sort.length !== page.sort.length) {
        showToast('info', '表结构已更新，已清除失效的筛选或排序条件')
        void load({
          offset: 0,
          sort,
          filter: invalidFilter ? null : page.filter,
          search: invalidSearch ? null : page.search
        })
      } else void load()
    } else {
      ticket.current++
      setLoading(false)
    }
  }, [revision, connection.open, production, table.name])
  useEffect(() => {
    if (!active || busy || dirty || request || paused || !auto || !connection.open || stale) return
    const timer = setTimeout(() => void load({}, true), auto * 1000)
    return () => clearTimeout(timer)
  }, [active, busy, dirty, request, paused, auto, connection.open, stale, page.token])
  async function materialize(ids, cols) {
    if (!ids.some((i) => cols.some((c) => cell(i, c)?.deferred)))
      return ids.map((i) => cols.map((c) => cell(i, c)))
    const original = ids.filter((i) => i >= 0)
    const data = await api.readCells(page.token, original, cols)
    if (!data.success) throw Error(data.message)
    let k = 0
    return ids.map((i) => {
      const values = i < 0 ? [] : data.rows[k++]
      return cols.map((c, j) => (cell(i, c)?.deferred ? values[j] : cell(i, c)))
    })
  }
  async function save(previewOnly = false) {
    if (gate.current || busy || !dirtyRef.current.size || !canInsert) return false
    const edits = Array.from(dirtyRef.current, ([index, d]) => ({ index, ...d }))
    gate.current = true
    setSaveProgress({ label: '正在准备变更摘要' })
    setError('')
    try {
      for (const { index, changes, deleted } of edits) {
        if (deleted) continue
        try {
          for (const [k, v] of Object.entries(changes)) validate(page.fields[k], v)
          if (index < 0)
            page.fields.forEach((f, c) => {
              if (!f.generated && !f.nullable && !f.auto && f.defaultSql == null && changes[c] === undefined)
                throw Error(f.name + ' 为必填字段')
            })
        } catch (e) {
          throw Error((index < 0 ? '新增记录 ' + -index : '记录 ' + (page.offset + index + 1)) + ' · ' + e.message)
        }
      }
      const options = { token: page.token, edits, unlocked }
      const compact = edits.some(edit => Object.values(edit.changes || {}).some(isLongText))
      const preview = compact ? { success: true } : await api.changePage({ ...options, preview: true })
      if (!preview.success) throw Error(preview.message)
      const detail = edits.flatMap(({ index, changes, deleted }) => {
        const record = index < 0 ? '新增 ' + -index : page.offset + index + 1
        if (deleted)
          return page.fields.flatMap((f, c) =>
            f.primary ? [[record, f.name, textOf(page.rows[index][c]), '删除整条记录']] : []
          )
        if (index < 0 && !Object.keys(changes).length) return [[record, '全部字段', '—', '数据库默认值']]
        return Object.entries(changes).map(([key, v]) => [
          record,
          page.fields[key].name,
          index < 0 ? '—' : textOf(page.rows[index][key]),
          reviewText(textOf(v))
        ])
      })
      if (
        !(await ask({
          type: 'review',
          title: previewOnly ? '查看变更' : '确认保存修改',
          context: [connection.name, database.name, table.name].join(' / '),
          production,
          summary,
          detail,
          compact,
          sql: preview.sql,
          previewOnly,
          remove: counts.remove
        })) ||
        previewOnly
      )
        return false
      if (compact && api.stageText) setSaveProgress({ label: '正在传输长文本', percent: 0 })
      const res = await saveChanges(api, options, setSaveProgress)
      if (res.conflicts) {
        const diff = []
        for (const { index, current } of res.conflicts) {
          const result = await api.readCells(
            page.token,
            [index],
            page.fields.map((_, i) => i)
          )
          if (!result.success) throw Error(result.message)
          const before = result.rows[0]
          const draft = drafts.get(index)
          page.fields.forEach((f, c) => {
            if (!current || textOf(before[c]) !== textOf(current[c]) || Object.hasOwn(draft.changes, c))
              diff.push([
                page.offset + index + 1,
                f.name,
                textOf(before[c]),
                current ? textOf(current[c]) : '已删除',
                draft.deleted ? '待删除' : textOf(draft.changes[c] === undefined ? before[c] : draft.changes[c])
              ])
          })
        }
        const choice = await ask({
          type: 'conflict',
          title: '记录已变化，整批未提交',
          detail: diff,
          missing: res.conflicts.some((x) => !x.current)
        })
        if (choice === 'reload') {
          reset()
          await load()
        }
        if (choice === 'merge') {
          const merged = await api.rebasePage(page.token, res.conflicts)
          if (!merged.success) throw Error(merged.message)
          setPage((prev) => ({ ...prev, rows: merged.rows }))
          showToast('info', '已保留你的修改并更新原始值，请核对后重新保存')
        }
        return false
      }
      if (!res.success) throw Error(res.message)
      invalidateTableDataCache(connection.id, database.name, table.name)
      reset()
      setStale(true)
      showToast('success', res.message)
      await load()
      return true
    } catch (e) {
      showToast('error', e.message)
      return false
    } finally {
      gate.current = false
      setSaveProgress(null)
    }
  }
  async function guard() {
    if (gate.current || request) return false
    if (!dirtyRef.current.size) return true
    const decision = await ask({
      type: 'leave',
      title: '有未保存的修改',
      context: connection.name + ' / ' + database.name + ' / ' + table.name,
      summary
    })
    if (decision === 'save') return save()
    return decision === 'discard' ? reset : false
  }
  async function navigate(patch) {
    if (busy) return
    const proceed = await guard()
    if (!proceed) return
    if (typeof proceed === 'function') proceed()
    return load(dirty ? { ...patch, after: null } : patch)
  }
  useLayoutEffect(() => registerTableGuard(tabId, connection.id, guard))
  useSaveShortcut(active, () => {
    if (dirty) void save()
  })
  async function count() {
    const seq = ++ticket.current
    setLoading(true)
    try {
      const res = await api.countPage(loadParams())
      if (seq !== ticket.current) return
      if (!res.success) throw Error(res.message)
      setPage((prev) => ({ ...prev, total: res.total }))
      return res.total
    } catch (e) {
      setError(e.message)
    } finally {
      if (seq === ticket.current) setLoading(false)
    }
  }
  return {
    page,
    drafts,
    stage,
    isCurrent,
    cell,
    canChangeRow,
    canEdit,
    applyCells,
    materialize,
    counts,
    summary,
    dirty,
    busy,
    loading,
    saving,
    saveProgress,
    save,
    reset,
    load,
    navigate,
    count,
    stop,
    locked,
    unlocked,
    setUnlocked,
    production,
    editable,
    canInsert,
    reason,
    auto,
    setAuto,
    error,
    setError,
    loadParams
  }
}
