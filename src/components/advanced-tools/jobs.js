import { useState, useRef, useEffect } from 'react'
import { create } from 'zustand'
import { backend } from '@/services/backend'
import { useTabStore } from '../../stores/useTabStore'
import { useToast } from '../../contexts/ToastContext'
import { useCommands } from '../layout/commands'
import { useSaveShortcut } from '../../hooks/useSaveShortcut'
import { toolName } from './catalog'

export const useJobs = create(() => ({ live: {}, revision: 0 }))
const queue = []
const active = new Map()
const update = (id, patch) =>
  useJobs.setState((s) => ({
    live: { ...s.live, [id]: { ...s.live[id], ...patch } }
  }))
const finish = (id) =>
  useJobs.setState((s) => {
    const live = { ...s.live }
    delete live[id]
    return { live, revision: s.revision + 1 }
  })
const writing = new Set(['transfer', 'dataSync', 'schemaSync', 'restore', 'script', 'import'])
function schedule() {
  if (!queue.length || active.size >= 2) return
  const conflicts = (a, b) =>
    (writing.has(a.mode) || writing.has(b.mode)) &&
    (!a.resources.length || !b.resources.length || a.resources.some((key) => b.resources.includes(key)))
  const index = queue.findIndex(
    (task, n) => ![...active.values(), ...queue.slice(0, n)].some((other) => conflicts(task, other))
  )
  if (index < 0) return
  const [next] = queue.splice(index, 1)
  active.set(next.id, next)
  next.start().finally(() => {
    active.delete(next.id)
    finish(next.id)
    schedule()
  })
  schedule()
}
export async function cancelJob(id) {
  const index = queue.findIndex((t) => t.id === id)
  if (index >= 0) {
    const [task] = queue.splice(index, 1)
    task.resolve({ canceled: true, status: 'cancelled', message: '已取消排队' })
    finish(id)
    schedule()
    return
  }
  if (active.has(id)) {
    update(id, { status: 'cancelling' })
    for (let attempt = 0; active.has(id) && attempt < 8; attempt++) {
      const res = await backend.transfer.cancel(id)
      if (res.success && res.accepted !== false) return
      await new Promise((resolve) => setTimeout(resolve, 125))
    }
    if (active.has(id) && useJobs.getState().live[id])
      update(id, { status: 'running', message: '尚未收到停止确认，请重试' })
  }
}
export const locationOf = (db) => ({
  connectionId: db.connectionId ? Number(db.connectionId) : undefined,
  databaseName: db.databaseName,
  schemaName: db.schemaName || undefined,
  tableName: db.tableName || undefined
})
export const locationName = (db) =>
  [db.label, db.databaseName, db.schemaName, db.tableName].filter(Boolean).join(' / ')

export function useJob(tools, config, cancelPreview) {
  const [id, setId] = useState(null)
  const [error, setError] = useState('')
  const [last, setLast] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveName, setSaveName] = useState(null)
  const running = useRef(false)
  const live = useJobs((s) => s.live[id])
  const { showToast } = useToast()
  const openSave = () => setSaveName(toolName(tools.mode) + ' · ' + (config.source?.databaseName || '新配置'))
  useSaveShortcut(tools.active && tools.mode !== 'er', openSave)
  useCommands(tools.active, {
    ...(tools.mode === 'er' ? {} : { save: openSave, saveTool: openSave }),
    stop: () => (id ? cancelJob(id) : cancelPreview?.())
  })
  async function save() {
    if (!saveName?.trim() || saving) return
    setError('')
    setSaving(true)
    try {
      await backend.tools.store('template', {
        id: crypto.randomUUID(),
        title: saveName.trim(),
        mode: tools.mode,
        started: Date.now(),
        config
      })
      useJobs.setState((s) => ({ revision: s.revision + 1 }))
      setSaveName(null)
      showToast('success', '配置已保存到任务中心')
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }
  const submit = async (mode, payload = {}, callback) => {
    if (running.current) return
    running.current = true
    setError('')
    setLast(null)
    let statement = null
    const key = crypto.randomUUID()
    const title =
      toolName(mode) +
      ' · ' +
      [config.source?.databaseName, config.target?.databaseName].filter(Boolean).join(' → ')
    const entry = {
      id: key,
      tab: tools.id,
      mode,
      title,
      started: Date.now(),
      status: 'queued',
      logs: [],
      config
    }
    useTabStore.getState().updateTool(tools.id, { busy: true })
    update(key, entry)
    setId(key)
    try {
      const res = await new Promise((resolve, reject) => {
        queue.push({
          id: key,
          mode,
          resources: [config.source, config.target, payload.source, payload.target, payload.request]
            .filter((v) => v?.connectionId)
            .map((v) => JSON.stringify([String(v.connectionId), v.databaseName])),
          resolve,
          start: async () => {
            update(key, { status: 'running', started: Date.now() })
            try {
              resolve(
                await backend.tools.run({ ...payload, config, mode, taskId: key, title }, (event) => {
                  const current = useJobs.getState().live[key]
                  if (!current) return
                  // 进度可能在同一帧内跨越读表、提交和切表。语句与表序号一起保留在当前窗口。
                  if (mode === 'transfer' && event.currentSql && !['BEGIN', 'COMMIT', 'ROLLBACK'].includes(event.currentSql)) {
                    statement = {
                      sql: event.currentSql,
                      side: event.sqlSide,
                      tableIndex: event.tableIndex ?? current.tableIndex
                    }
                  }
                  update(key, {
                    ...event,
                    statement,
                    ...(event.tableResult ? {
                      tableStates: { ...current.tableStates, [event.tableResult.table]: event.tableResult.status }
                    } : {}),
                    logs: event.log ? [...current.logs.slice(-199), event.message] : current.logs
                  })
                })
              )
            } catch (e) {
              reject(e)
            }
          }
        })
        schedule()
      })
      setLast({
        status: res.status,
        statement,
        message: res.message || (res.canceled ? '已取消' : res.success ? '操作完成' : '执行失败')
      })
      if (res.logWarning) showToast('error', '执行日志保存失败 · ' + res.logWarning)
      if (res.historyWarning) showToast('error', '任务记录保存失败 · ' + res.historyWarning)
      if (!res.success && !res.canceled) setError(res.message || '执行失败')
      await callback?.(res)
      return res
    } catch (e) {
      setError(e.message || '请求中断，请先核对目标状态')
    } finally {
      running.current = false
      useTabStore.getState().updateTool(tools.id, { busy: false })
      setId(null)
    }
  }
  return {
    live,
    busy: !!id,
    submit,
    stop: () => cancelJob(id),
    pause: async () => {
      const res = await backend.transfer.decide(id, 'pause')
      if (!res.success) showToast('error', res.message)
      else if (useJobs.getState().live[id] && !useJobs.getState().live[id].waiting) update(id, { pauseRequested: true })
    },
    decide: async (decision, options) => {
      const res = await backend.transfer.decide(id, decision, { ...options, decisionId: live?.decisionId })
      if (!res.success) showToast('error', res.message)
      return res.success
    },
    error,
    setError,
    last,
    saving,
    saveName,
    setSaveName,
    save,
    openSave,
    reset: () => {
      setError('')
      setLast(null)
    }
  }
}
export const statusNames = {
  running: '执行中',
  queued: '等待中',
  cancelling: '正在取消',
  cancelled: '已取消',
  partial: '部分完成',
  interrupted: '中断待核对',
  success: '已完成',
  failed: '失败'
}
export function useList(kind, scope, limit = 100) {
  const [loading, setLoading] = useState(true)
  const [items, setItems] = useState(null)
  const rows = items?.scope === scope && items?.kind === kind ? items.rows : []
  const [error, setError] = useState('')
  const [revision, refresh] = useState(0)
  const tick = useJobs((s) => s.revision)
  useEffect(() => {
    let current = true
    setLoading(true)
    backend.tools
      .list(kind, scope, 0, limit)
      .then((items) => {
        if (current) {
          setItems({ scope, kind, rows: items })
          setError('')
        }
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [tick, revision, kind, scope, limit])
  return { rows, loading, error, refresh: () => refresh((n) => n + 1) }
}
