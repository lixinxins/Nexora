import ToolProgress from './ToolProgress'
import { useState } from 'react'
import { Clock, Play, FloppyDisk, ArrowSquareOut, ListChecks, Trash } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useTabStore } from '../../stores/useTabStore'
import { useConfirmDialog } from '../ConfirmDialog'
import { cancelJob, useList, useJobs, statusNames } from './jobs'
import { ToolEmpty, ToolSearch, ToolError, ToolTable } from './ToolControls'

export function JobBar({ job, save = true }) {
  const { last, saveName } = job
  if (job.busy) return null
  return (
    <>
      {saveName != null && (
        <form
          className="wb-line wb-save"
          onSubmit={(e) => {
            e.preventDefault()
            job.save()
          }}
        >
          <FloppyDisk /> 保存配置{' '}
          <input
            autoFocus
            required
            maxLength={96}
            value={saveName}
            onChange={(e) => job.setSaveName(e.target.value)}
          />
          <button className="wb-primary" disabled={job.saving}>
            保存
          </button>
          <button type="button" onClick={() => job.setSaveName(null)}>
            取消
          </button>
        </form>
      )}
      {(save || (last && !job.error)) && (
        <div className="wb-line wb-progress" data-tone={last?.status}>
          <span>{(!job.error && last?.message) || '配置可保存到任务中心，重新打开时将再次检查目标。'}</span>
          {save && (
            <button className="wb-end" onClick={job.openSave}>
              <FloppyDisk />
              保存配置
            </button>
          )}
        </div>
      )}
    </>
  )
}
const filters = { all: '全部', active: '运行中', finished: '已完成', failed: '异常与取消', saved: '已保存配置' }
export default function TaskCenter({ initialFilter }) {
  const [filter, setFilter] = useState(initialFilter || 'all')
  const [search, setSearch] = useState('')
  const [removing, setRemoving] = useState(false)
  const [selected, select] = useState(null)
  const [error, setError] = useState('')
  const live = useJobs((s) => s.live)
  const history = useList('job', undefined, 500)
  const templates = useList('template', undefined, 500)
  const { confirm, confirmDialog } = useConfirmDialog()
  const saved = filter === 'saved'
  const jobs = [...Object.values(live), ...history.rows.filter((r) => !live[r.id])]
  const rows = (saved ? templates.rows : jobs).filter((r) => {
    if (filter === 'finished' && r.status !== 'success') return false
    if (filter === 'active' && !live[r.id]) return false
    if (filter === 'failed' && (live[r.id] || r.status === 'success')) return false
    return (r.title + ' ' + (r.message || '')).toLowerCase().includes(search.toLowerCase())
  })
  function open(r) {
    if (live[r.id]) return useTabStore.setState({ activeTool: r.tab })
    const config =
      r.mode === 'transfer' && r.remaining?.length
        ? {
            ...r.config,
            ...(r.config?.scope === 'single' ? {} : { scope: 'multi', selected: r.remaining }),
            recovery: { committed: r.committed || [], remaining: r.remaining, message: r.message }
          }
        : r.config
    useTabStore.getState().openTool(r.mode.replace('Sync', ''), { config, source: config?.source })
  }
  async function remove(r) {
    if (
      !(await confirm({
        title: '删除记录',
        message: '删除“' + r.title + '”？此操作只移除本地记录。',
        confirmLabel: '删除'
      }))
    )
      return
    setRemoving(true)
    setError('')
    try {
      await backend.tools.remove(saved ? 'template' : 'job', r.id)
      ;(saved ? templates : history).refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setRemoving(false)
    }
  }
  const item = rows.find((r) => r.id === selected)
  return (
    <div className="wb-page">
      {confirmDialog}
      <ToolProgress
        pending={removing ? '正在删除记录' : ''}
        waiting={saved ? templates.loading && '读取已保存配置' : history.loading && '刷新任务记录'}
      />
      <header className="wb-line">
        <ListChecks />
        <h2>任务中心</h2>
        <span className="wb-muted">运行中 {Object.keys(live).length} · 最近 500 条</span>
        <div className="wb-end" />
        <ToolSearch placeholder="查找任务或错误" value={search} onChange={setSearch} />
      </header>
      <div className="wb-line">
        {Object.entries(filters).map(([k, label]) => (
          <button key={k} aria-pressed={k === filter} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </div>
      <ToolError>{error || history.error || templates.error}</ToolError>
      {rows.length ? (
        <section className="wb-panel wb-fill">
          <ToolTable
            key={filter + search}
            headers={
              <tr>
                <th>任务</th>
                <th>时间</th>
                <th>状态</th>
                <th>进度 / 结果</th>
                <th>操作</th>
              </tr>
            }
            rows={rows}
            renderRow={(r) => (
              <tr key={r.id} onClick={() => select(r.id)}>
                <td>
                  <button onClick={() => select(r.id)}>{r.title}</button>
                </td>
                <td>{new Date(r.started).toLocaleString('zh-CN', { hour12: false })}</td>
                <td data-tone={r.status}>{statusNames[r.status] || '配置'}</td>
                <td title={r.message}>
                  {live[r.id] && (
                    <progress aria-label={r.title} max={r.total || 1} value={r.total ? r.current : undefined} />
                  )}
                  {r.total > 0 ? r.current + ' / ' + r.total + ' · ' : ''}
                  {r.message || '—'}
                </td>
                <td>
                  <div className="wb-line">
                    <button onClick={() => open(r)}>
                      {live[r.id] ? <ArrowSquareOut /> : <Play />}
                      {live[r.id]
                        ? '查看'
                        : r.mode === 'transfer' && r.remaining?.length
                          ? '只重试未提交表'
                          : '载入配置'}
                    </button>
                    {!live[r.id] ? (
                      <button title="删除记录" disabled={removing} onClick={() => remove(r)}>
                        <Trash />
                      </button>
                    ) : (
                      <button disabled={r.status === 'cancelling'} onClick={() => cancelJob(r.id)}>
                        停止
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}
          />
        </section>
      ) : (
        !(saved ? templates.loading : history.loading) && <ToolEmpty icon={Clock} title="暂无匹配的任务" />
      )}
      {item && (
        <div className="wb-panel wb-logs">
          <strong>
            {item.title} · {item.elapsed != null ? (item.elapsed / 1000).toFixed(2) + ' 秒' : '详情'}
          </strong>
          <pre>
            {[...(item.logs || []), item.message].filter(Boolean).join('\n') || '重新载入后可查看并修改配置。'}
          </pre>
        </div>
      )}
    </div>
  )
}
