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

export default function ToolProgress({ job, pending, waiting, db, label, unit, onStop, onCancelPreview }) {
  const live = job?.live
  const activity = live || pending
  const { current = 0, total = 0, tableIndex, tableTotal } = activity || {}
  const caption = live
    ? statusNames[live.status]
    : label || (pending || job?.busy || job?.saving ? '处理中' : '加载数据')
  const message = live
    ? live.message || (live.status === 'queued' ? '等待前序任务完成' : '正在启动' + toolName(live.mode))
    : (typeof pending === 'string' ? pending : pending?.message) ||
      (job?.busy ? '正在刷新结果' : job?.saving ? '正在保存配置' : waiting || loadingMessage(db))
  if (!message) return job?.error ? <ToolError>{job.error}</ToolError> : null
  const suffix = units[activity?.unit || unit] || ''
  const stop = live ? job.stop : onCancelPreview || onStop
  return (
    <section className="wb-tool-progress" aria-label="操作进度">
      <div className="wb-line" role="status">
        <CircleNotch className="database-load-spinner" />
        <strong>{live?.waiting ? '等待处理' : caption}</strong>
        {!!tableIndex && (
          <small>
            第 {tableIndex} / {tableTotal} 张表
          </small>
        )}
        <span title={message}>{live?.waiting ? '当前表未提交' : message}</span>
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
        {live?.waiting && (
          <>
            {live.mode === 'transfer' && (
              <button type="button" className="wb-primary" onClick={() => job.decide('reconfigure')}>
                修改配置后继续
              </button>
            )}
            <button type="button" onClick={() => job.decide('retry')}>
              按原计划重试
            </button>
            <button type="button" onClick={() => job.decide('skip')}>
              跳过当前表
            </button>
          </>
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
      {live?.waiting && <ToolError>{message}</ToolError>}
      <progress aria-label={message} max={total || 1} value={total ? current : undefined} />
    </section>
  )
}
