import { useEffect, useState } from 'react'
import { CircleNotch, Stop } from '@phosphor-icons/react'
import { statusNames } from './jobs'
import { toolName } from './catalog'
import { ToolError } from './ToolControls'

export function loadingMessage(db, side = '') {
  if (db?.pending)
    return db.databaseName ? `加载${side}数据表 · ${db.databaseName}` : `加载${side}数据库 · ${db.label}`
  if (db?.loadingFields) return `读取${side}字段 · ${db.tableName}`
  return ''
}

const units = { tables: '张表', rows: '行', statements: '条语句' }

export default function ToolProgress({ job, pending, waiting, db, label, unit, onStop, onCancelPreview, children }) {
  const live = job?.live
  const finished = !live && children && job?.last
  const editing = live?.sqlPhase === 'edit'
  const repaired = live?.sqlPhase === 'done'
  const transfer = live?.mode === 'transfer'
  const paused = live?.sqlPhase === 'paused'
  const special = ['value', 'conflict', 'paused'].includes(live?.sqlPhase)
  const processed = (live?.committedCount || 0) + (live?.skippedCount || 0)
  const activity = live || pending
  const { current = 0, total = 0, tableIndex, tableTotal } = activity || {}
  const caption = finished ? statusNames[finished.status] : live
    ? statusNames[live.status]
    : label || (pending || job?.busy || job?.saving ? '处理中' : '加载数据')
  const message = finished ? finished.message : live
    ? live.message || (live.status === 'queued' ? '等待前序任务完成' : '正在启动' + toolName(live.mode))
    : (typeof pending === 'string' ? pending : pending?.message) ||
      (job?.busy ? '正在刷新结果' : job?.saving ? '正在保存配置' : waiting || loadingMessage(db))
  if (!message && !children) return job?.error ? <ToolError>{job.error}</ToolError> : null
  const suffix = units[activity?.unit || unit] || ''
  const stop = live ? job.stop : onCancelPreview || onStop
  return (
    <section className="wb-tool-progress" aria-label="操作进度">
      <div className="wb-line" role="status">
        {!live?.waiting && !finished && <CircleNotch className="database-load-spinner" />}
        <strong>{paused ? '已暂停' : repaired ? '等待继续' : editing ? 'SQL 执行失败' : live?.waiting ? '等待处理' : caption}</strong>
        {!!tableIndex && (
          <small>
            第 {tableIndex} / {tableTotal} 张表
          </small>
        )}
        <span title={message}>{editing ? live.sqlContext : live?.waiting && !repaired && !paused ? '当前表待处理' : message}</span>
        {total > 0 ? (
          <b>
            {current.toLocaleString()} / {total.toLocaleString()} {suffix} ·{' '}
            {Math.floor((current * 100) / total)}%
          </b>
        ) : current > 0 ? (
          <b>
            已处理 {current.toLocaleString()} {suffix}
          </b>
        ) : null}
        {live?.waiting && !editing && !repaired && !special && (
          <>
            {live.mode === 'transfer' && (
              <button type="button" className="wb-primary" onClick={() => job.decide('reconfigure')}>
                修改配置后继续
              </button>
            )}
            {live.canRetry !== false && (
              <button type="button" onClick={() => job.decide('retry')}>
                按原计划重试
              </button>
            )}
            <button type="button" onClick={() => job.decide('skip')}>
              跳过当前表
            </button>
          </>
        )}
        {paused && <button className="wb-primary" onClick={() => job.decide('resume')}>继续迁移</button>}
        {transfer && !live.waiting && live.status === 'running' && (
          <button disabled={live.pauseRequested} onClick={job.pause}>{live.pauseRequested ? '已请求暂停' : '提交后暂停'}</button>
        )}
        {stop && (
          <button
            type="button"
            disabled={live?.status === 'cancelling' || !!pending?.cancelling}
            title={onCancelPreview ? '取消预览（Esc）' : undefined}
            onClick={stop}
          >
            <Stop />
            {onCancelPreview ? (pending.cancelling ? '取消中…' : '取消预览') : '停止'}
          </button>
        )}
      </div>
      {live?.waiting && !repaired && !paused && <ToolError>{message}</ToolError>}
      {transfer && live.waiting && <WaitTime started={live.waitStarted} />}
      {transfer && live.overallTotal > 0 && <>
        <div className="wb-transfer-totals">
          <strong>总体进度 {processed} / {live.overallTotal} 张 · {(processed * 100 / live.overallTotal).toFixed(1)}%</strong>
          <span>已提交 {live.committedCount} 张</span>
          <span>空表跳过 {live.skippedCount} 张</span>
          <span>待处理 {live.overallTotal - processed} 张</span>
          {!!live.failedCount && <strong data-tone="danger">失败 {live.failedCount} 张</strong>}
        </div>
        <progress aria-label="总体进度" max={live.overallTotal} value={processed} />
        <div className="wb-transfer-totals">
          <strong>{live.currentTable || '准备中'}</strong>
          <span>已读取 {(live.readRows || 0).toLocaleString()} 行</span>
          <span>{live.staged ? '写入临时表' : '本表已写入'} {(live.writtenRows || 0).toLocaleString()} 行</span>
          <span>累计提交 {((live.committedRows || 0) + (live.segmentRows || 0)).toLocaleString()} 行</span>
        </div>
      </>}
      {!finished && !(transfer && live.overallTotal) && <progress aria-label={message} max={total || 1} value={total ? current : undefined} />}
      {children}
      {transfer && !live.waiting && live.logs.length > 0 && <div className="wb-transfer-recent" aria-label="最近执行日志">
        {live.logs.slice(-3).map((line, n) => <div key={n} title={line}>{line}</div>)}
      </div>}
    </section>
  )
}

function WaitTime({ started }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return started ? <small>已等待 {Math.max(0, Math.floor((now - started) / 1000))} 秒</small> : null
}
