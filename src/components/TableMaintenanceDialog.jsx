import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, Wrench, X } from '@phosphor-icons/react'
import { backend, isMock } from '@/services/backend'
import { maintenance, maintenanceReport, maintenanceSql } from '@/shared/table-maintenance'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { useOverlayDismiss } from '../hooks/useOverlayDismiss'
import { useOverlayLock } from '../stores/useOverlayStore'
import '../styles/components/table-maintenance.css'

export default function TableMaintenanceDialog({ connection, database, table, tables = [table], kind, minimized, hidden, onMinimize, onRestore, onClose }) {
  const panel = useRef(null)
  const backdrop = useRef(null)
  const started = useRef(false)
  const [running, setRunning] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [result, setResult] = useState(null)
  const [copyState, setCopyState] = useState('')
  const { label, purpose, impact } = maintenance[kind]
  const { engine } = connection
  const [step, setStep] = useState(0)
  const batch = tables.length > 1
  const title = batch ? tables.length + ' 张表' : table.name
  const target = [connection.name, database.name, table.schemaName, title].filter(Boolean).join(' / ')
  const sql = result?.sql || tables.map(t => maintenanceSql(engine, t.schemaName, t.name, kind)).join(';\n')
  const report = result?.batchReport || (result && maintenanceReport(kind, result, engine))
  const close = running ? onMinimize : () => onClose(!!result)
  const inactive = useRef(null)
  useOverlayLock(!hidden && !minimized)
  useOverlayDismiss(backdrop, close, !hidden && !minimized)
  useDialogFocus(minimized ? inactive : panel, close)
  useEffect(() => {
    if (!running) return
    const start = Date.now()
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [running])

  async function execute() {
    if (started.current) return
    started.current = true
    setRunning(true)
    setCopyState('')
    panel.current?.focus()
    const start = performance.now()
    try {
      const results = []
      for (const item of tables) {
        setStep(results.length + 1)
        const response = await backend.sidebar.maintain({
          connectionId: connection.id, databaseName: database.name, schemaName: item.schemaName,
          tableName: item.name, kind, label
        })
        if (!batch) {
          setResult({ ...response, elapsedMs: Math.round(performance.now() - start) })
          return
        }
        const report = maintenanceReport(kind, response, engine)
        results.push({ name: item.name, report })
      }
      const errors = results.filter(r => r.report.tone === 'error').length
      const warnings = results.filter(r => r.report.tone === 'warning').length
      const batchReport = {
        title: isMock ? '模拟演示' : '批量维护结束',
        tone: errors ? 'error' : warnings ? 'warning' : 'info',
        summary: isMock ? '未执行真实维护。' : '共 ' + results.length + ' 张表，错误 ' + errors + ' 张，需关注 ' + warnings + ' 张。',
        rows: results.flatMap(({name, report}) => [
          {table:name, operation:kind, type:report.tone, message:report.title + ' · ' + report.summary}, ...report.rows
        ])
      }
      setResult({ batchReport, elapsedMs: Math.round(performance.now() - start) })
    } catch (error) {
      setResult({ success: false, message: error.message, elapsedMs: Math.round(performance.now() - start) })
    } finally {
      setRunning(false)
    }
  }

  async function copy() {
    const text = report
      ? [target, label, sql + ';', report.title, report.summary, duration,
          ...report.rows.map(r => [r.table, r.operation, r.type, r.message].join('\t'))].join('\n')
      : sql + ';'
    try {
      await navigator.clipboard.writeText(text)
      setCopyState('已复制')
    } catch {
      setCopyState('复制失败')
    }
  }
  const duration = result ? '耗时 ' + (result.durationMs ?? result.elapsedMs) + ' ms' : ''
  if (hidden) return null
  if (minimized) return createPortal(
    <button type="button" className="nt-maintenance-task" title={target} onClick={onRestore}>
      <Wrench />
      <span translate="no">{title}</span>
      <strong>{label} · {running ? elapsed + ' 秒' : report?.title}</strong>
    </button>,
    document.body
  )
  return createPortal(
    <div className="confirm-dialog-backdrop" ref={backdrop}>
      <div className="nx-q nx-q-dialog nt-maintenance" role="dialog" aria-modal="true"
        aria-labelledby="maintenance-title" ref={panel} tabIndex={-1}>
        <header>
          <strong id="maintenance-title"><Wrench />{label}</strong>
          {running ? <button onClick={onMinimize}>后台运行</button> : <button aria-label="关闭" onClick={close}><X /></button>}
        </header>
        <section>
          <div className="nt-maintenance-target">
            <b translate="no">{engine}</b>
            {connection.environment === 'production' && <b className="nt-production">生产环境</b>}
            <span translate="no">{target}</span>
          </div>
          {!report && <p>{purpose}</p>}
          {!report && !running && <p className="nt-maintenance-impact">{isMock ? '当前为模拟模式，不会执行真实维护。' : impact}</p>}
          <pre translate="no">{sql};</pre>
          {running && (
            <div className="nt-progress" role="status">
              {batch ? '正在执行 ' + step + ' / ' + tables.length : '正在等待数据库返回'} · {elapsed} 秒
              <progress aria-label="维护执行中" />
            </div>
          )}
          {report && (
            <>
              <div className="nt-maintenance-result" data-tone={report.tone} role="status">
                <strong>{report.title}</strong>
                <span>{duration}</span>
                <p translate={report.tone === 'error' ? 'no' : undefined}>{report.summary}</p>
              </div>
              {!!report.rows.length && (
                <div className="nt-maintenance-details">
                  <table>
                    <thead><tr><th>表名</th><th>操作</th><th>类型</th><th>数据库返回信息</th></tr></thead>
                    <tbody translate="no">
                      {report.rows.map((row, index) => (
                        <tr key={index}>
                          <td>{row.table || table.name}</td><td>{row.operation || kind}</td>
                          <td data-tone={row.type}>{row.type || '—'}</td><td>{row.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
        <footer>
          <button onClick={copy}><Copy />{copyState || (report ? '复制报告' : '复制 SQL')}</button>
          <span className="nq-spacer" />
          {report ? <button className="nq-primary" onClick={close}>关闭</button> : (
            <>
              {!running && <button onClick={close}>取消</button>}
              <button className="nq-primary" disabled={running} onClick={execute}>
                {running ? '执行中…' : isMock ? '模拟执行' : '确认执行'}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>,
    document.body
  )
}
