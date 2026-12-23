import ToolProgress from './ToolProgress'
import { useState, useMemo, useEffect } from 'react'
import { resumeConfig, recoveryBlocks } from './transfer-recovery'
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
  const blocks = useMemo(() => recoveryBlocks(history.rows), [history.rows])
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
  async function open(r) {
    if (live[r.id]) return useTabStore.setState({ activeTool: r.tab })
    if (blocks.has(r.id)) return
    const config = r.mode === 'transfer' && r.remaining?.length ? resumeConfig(r) : r.config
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
                <td data-tone={r.status}>{r.waiting ? (r.sqlPhase === 'paused' ? '已暂停' : '等待处理') : statusNames[r.status] || '配置'}</td>
                <td title={r.message}>
                  {live[r.id] && (
                    <progress aria-label={r.title} max={r.overallTotal || r.total || 1} value={r.overallTotal ? r.committedCount + r.skippedCount : r.total ? r.current : undefined} />
                  )}
                  {r.overallTotal ? (r.committedCount + r.skippedCount) + ' / ' + r.overallTotal + ' 张 · ' : r.total > 0 ? r.current + ' / ' + r.total + ' · ' : ''}
                  {blocks.get(r.id) || r.message || '—'}
                </td>
                <td>
                  <div className="wb-line">
                    <button disabled={blocks.has(r.id)} title={blocks.get(r.id)} onClick={() => open(r)}>
                      {live[r.id] ? <ArrowSquareOut /> : <Play />}
                      {live[r.id]
                        ? '查看'
                        : r.mode === 'transfer' && r.remaining?.length
                          ? blocks.has(r.id) ? '已被后续任务接替' : r.uncertain || r.status === 'interrupted' ? '核对后继续' : '只重试未提交表'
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
          {item.mode === 'transfer' && !live[item.id] && !saved
            ? <HistoryLog key={item.id} item={item} />
            : <pre>{[...(item.logs || []), item.message].filter(Boolean).join('\n') || '重新载入后可查看并修改配置。'}</pre>}
        </div>
      )}
    </div>
  )
}

function HistoryLog({ item }) {
  const [page, setPage] = useState(0)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setData(null)
    setError('')
    backend.tools.logs(item.id, page * 500).then((res) => {
      if (current) setData(res)
    }).catch((e) => { if (current) setError(e.message) })
    return () => { current = false }
  }, [item.id, page])
  const logs = data?.items?.length ? data.items : item.logs || []
  return <>
    <div className="wb-line">
      <span>已提交 {item.committed?.length || 0} 张 · 空表 {item.skipped?.length || 0} 张 · 待处理 {item.remaining?.length || 0} 张</span>
      {item.checkpoint && <span>当前表分段已提交 {item.checkpoint.rows} 行</span>}
      {data?.more && <button onClick={() => setPage(page + 1)}>更早日志</button>}
      {page > 0 && <button onClick={() => setPage(page - 1)}>较新日志</button>}
    </div>
    <ToolError>{error || item.logWarning}</ToolError>
    <pre>{[...logs, !page && item.message].filter(Boolean).join('\n')}</pre>
  </>
}
