import { metrics } from './ssh/model'
import { backend } from '@/services/backend'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowsClockwise,
  X,
  HardDrive,
  Cpu,
  Memory,
  Timer,
  Globe,
  Browsers,
  Spinner,
  WarningCircle,
  CheckCircle,
  XCircle
} from '@phosphor-icons/react'
// ── Helpers ──────────────────────────────────────────────────────────────────
function parsePercent(str) {
  return parseInt(str?.replace('%', '') ?? '0', 10) || 0
}
function memPercent(used, total) {
  if (!total) return 0
  return Math.round((used / total) * 100)
}
function ProgressBar({ value, warn = 70, danger = 90 }) {
  const cls = value >= danger ? 'danger' : value >= warn ? 'warn' : 'ok'
  return (
    <div className="ssi-progress-wrap">
      <div className={`ssi-progress-bar ${cls}`} style={{ width: `${Math.min(100, value)}%` }} />
    </div>
  )
}
function DockerStatusBadge({ status }) {
  const lower = status.toLowerCase()
  if (lower.startsWith('up'))
    return (
      <span className="ssi-badge ssi-badge-up">
        <CheckCircle size={11} weight="fill" /> 运行中
      </span>
    )
  if (lower.startsWith('exit') || lower.includes('stop'))
    return (
      <span className="ssi-badge ssi-badge-stop">
        <XCircle size={11} weight="fill" /> 已停止
      </span>
    )
  return (
    <span className="ssi-badge ssi-badge-other">
      <WarningCircle size={11} weight="fill" /> {status}
    </span>
  )
}
function bytes(n) {
  if (n == null) return '—'
  const unit = Math.min(4, Math.floor(Math.log(Math.max(n, 1)) / Math.log(1024)))
  return (n / 1024 ** unit).toFixed(1) + [' B', ' KiB', ' MiB', ' GiB', ' TiB'][unit]
}
function Trend({ values }) {
  return (
    <svg width="100%" height="42" viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true">
      <polyline
        fill="none"
        stroke="var(--primary)"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        points={values.map((v, i) => 300 - (values.length - i - 1) * 5 + ',' + (100 - v)).join(' ')}
      />
    </svg>
  )
}
export default function SshServerInfoPanel({ sessionId, width, onBeginResize, onClose, active }) {
  const [state, setState] = useState('loading')
  const [info, setInfo] = useState(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [seconds, interval] = useState(3)
  const [tick, force] = useState(0)
  const [points, series] = useState([])
  const previous = useRef(null),
    pending = useRef(null)
  const refresh = () => force((v) => v + 1)
  useEffect(() => {
    if (!active) return
    let stopped = false,
      timer,
      lastFull = 0
    async function poll() {
      if (pending.current) {
        await pending.current.catch(() => {})
        if (stopped) return
      }
      const dynamic = Date.now() - lastFull < 60000
      try {
        pending.current = backend.ssh.getServerInfo(sessionId, dynamic)
        const next = await pending.current
        if (stopped) return
        if (!dynamic) lastFull = Date.now()
        const rates = metrics(previous.current, next.sample)
        previous.current = next.sample
        series((old) => [
          ...old.slice(-59),
          { cpu: rates.cpu, mem: memPercent(next.memory.used, next.memory.total) }
        ])
        setInfo((old) => ({ ...old, ...next, rates, stamp: new Date().toLocaleTimeString() }))
        setState('success')
        if (seconds) timer = setTimeout(poll, seconds * 1000)
      } catch (e) {
        if (!stopped) {
          setState('error')
          setErrorMsg(e.message || String(e))
        }
      } finally {
        pending.current = null
      }
    }
    poll()
    return () => {
      stopped = true
      clearTimeout(timer)
      previous.current = null
    }
  }, [active, sessionId, seconds, tick])
  const memPct = info ? memPercent(info.memory.used, info.memory.total) : 0
  const swapPct = info?.swap ? memPercent(info.swap.used, info.swap.total) : 0
  return (
    <>
      <div className="ssi-resizer" title="拖动调整服务器信息面板宽度" onPointerDown={onBeginResize} />
      <aside className="ssi-panel" style={{ width, flexBasis: width }}>
        {/* Header */}
        <div className="ssi-header">
          <Browsers size={15} weight="fill" className="ssi-header-icon" />
          <span className="ssi-header-title">系统监控</span>
          <select aria-label="采样间隔" value={seconds} onChange={(e) => interval(+e.target.value)}>
            {[0, 3, 5, 10, 30].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' 秒' : '手动'}
              </option>
            ))}
          </select>
          <div className="ssi-header-actions">
            <button
              type="button"
              className="ssi-icon-btn"
              title="刷新"
              onClick={refresh}
              disabled={state === 'loading'}
            >
              <ArrowsClockwise size={14} className={state === 'loading' ? 'ssi-spin' : ''} />
            </button>
            <button type="button" className="ssi-icon-btn" title="关闭" onClick={onClose}>
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="ssi-body">
          {state === 'loading' && (
            <div className="ssi-center">
              <Spinner size={22} className="ssi-spin ssi-loading-icon" />
              <span>正在采集服务器信息…</span>
            </div>
          )}

          {state === 'error' && (
            <div className="ssi-center ssi-error-state">
              <WarningCircle size={28} weight="fill" />
              <span>{errorMsg || '获取失败，请重试'}</span>
              <button type="button" className="ssi-retry-btn" onClick={refresh}>
                重新获取
              </button>
            </div>
          )}

          {state === 'success' && info && (
            <>
              <section className="ssi-section">
                <div className="ssi-section-title">
                  CPU · {info.cores || '—'} 核 ·{' '}
                  {info.rates.cpu == null ? '等待采样' : info.rates.cpu.toFixed(1) + '%'}
                </div>
                <Trend values={points.map((p) => p.cpu).filter((n) => n != null)} />
                <div className="nx-rate">
                  <span>上行 ↑ {bytes(info.rates.tx)}/s</span>
                  <span>下行 ↓ {bytes(info.rates.rx)}/s</span>
                  <span>已发 {bytes(info.sample?.tx)}</span>
                  <span>已收 {bytes(info.sample?.rx)}</span>
                  <span>读 {bytes(info.rates.read)}/s</span>
                  <span>写 {bytes(info.rates.write)}/s</span>
                </div>
                <small>采样于 {info.stamp} · 磁盘容量和容器约每分钟更新</small>
              </section>
              <section className="ssi-section">
                <div className="ssi-section-title">
                  <Globe size={13} weight="fill" /> 系统概览
                </div>
                <div className="ssi-kv-grid">
                  <span className="ssi-label">操作系统</span>
                  <span className="ssi-value">{info.os || '—'}</span>
                  <span className="ssi-label">CPU 型号</span>
                  <span className="ssi-value ssi-mono">{info.cpuModel || '—'}</span>
                  <span className="ssi-label">登录用户</span>
                  <span className="ssi-value">{info.users || '—'}</span>
                  <span className="ssi-label">运行时间</span>
                  <span className="ssi-value">{info.uptime || '—'}</span>
                  <span className="ssi-label">系统负载</span>
                  <span className="ssi-value ssi-mono">
                    {info.load.load1} / {info.load.load5} / {info.load.load15}
                    <small className="ssi-muted"> (1 / 5 / 15 min)</small>
                  </span>
                </div>
              </section>

              {/* 内存 */}
              <section className="ssi-section">
                <div className="ssi-section-title">
                  <Memory size={13} weight="fill" /> 内存
                </div>
                <div className="ssi-mem-row">
                  <span className="ssi-mem-label">RAM 使用</span>
                  <span className="ssi-mem-pct">{memPct}%</span>
                  <span className="ssi-mem-detail">
                    {info.memory.used} MB / {info.memory.total} MB
                    <span className="ssi-muted"> (可用 {info.memory.available} MB)</span>
                  </span>
                </div>
                <ProgressBar value={memPct} />
                <Trend values={points.map((p) => p.mem)} />
                {info.swap && (
                  <>
                    <div className="ssi-mem-row" style={{ marginTop: 8 }}>
                      <span className="ssi-mem-label">Swap</span>
                      <span className="ssi-mem-pct">{swapPct}%</span>
                      <span className="ssi-mem-detail">
                        {info.swap.used} MB / {info.swap.total} MB
                      </span>
                    </div>
                    <ProgressBar value={swapPct} />
                  </>
                )}
              </section>

              {/* 磁盘 */}
              {info.disks.length > 0 && (
                <section className="ssi-section">
                  <div className="ssi-section-title">
                    <HardDrive size={13} weight="fill" /> 磁盘存储
                  </div>
                  <div className="ssi-disk-table">
                    <div className="ssi-disk-row ssi-disk-head">
                      <span>挂载点</span>
                      <span>总量</span>
                      <span>已用</span>
                      <span>可用</span>
                      <span>使用率</span>
                    </div>
                    {info.disks.map((d, i) => {
                      const pct = parsePercent(d.percent)
                      return (
                        <div key={i} className="ssi-disk-row">
                          <span className="ssi-mono ssi-disk-mount" title={`${d.source} → ${d.mountpoint}`}>
                            {d.mountpoint}
                          </span>
                          <span>{d.size}</span>
                          <span>{d.used}</span>
                          <span>{d.avail}</span>
                          <span>
                            <span
                              className={`ssi-pct-tag ${pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'}`}
                            >
                              {d.percent}
                            </span>
                            <div className="ssi-disk-bar">
                              <div
                                className={`ssi-disk-bar-fill ${pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok'}`}
                                style={{ width: `${Math.min(100, pct)}%` }}
                              />
                            </div>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}

              {/* Docker 容器 */}
              {info.dockerContainers.length > 0 && (
                <section className="ssi-section">
                  <div className="ssi-section-title">
                    <Cpu size={13} weight="fill" /> Docker 容器
                  </div>
                  <div className="ssi-container-list">
                    {info.dockerContainers.map((c, i) => (
                      <div key={i} className="ssi-container-item">
                        <div className="ssi-container-name">
                          {c.name} {c.usage}
                        </div>
                        <div className="ssi-container-meta">
                          <DockerStatusBadge status={c.status} />
                          <span className="ssi-muted ssi-mono ssi-container-image">{c.image}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Top 进程 */}
              {info.topProcesses.length > 0 && (
                <section className="ssi-section">
                  <div className="ssi-section-title">
                    <Timer size={13} weight="fill" /> 进程（按 CPU 排序）
                  </div>
                  <div className="ssi-proc-table">
                    <div className="ssi-proc-row ssi-proc-head">
                      <span>PID</span>
                      <span>USER</span>
                      <span>CPU%</span>
                      <span>MEM%</span>
                      <span>命令</span>
                    </div>
                    {info.topProcesses.map((p, i) => (
                      <div key={i} className="ssi-proc-row">
                        <span className="ssi-mono">{p.pid}</span>
                        <span>{p.user}</span>
                        <span className={parseFloat(p.cpu) >= 50 ? 'ssi-danger' : ''}>{p.cpu}</span>
                        <span>{p.mem}</span>
                        <span className="ssi-mono ssi-proc-cmd" title={p.command}>
                          {p.command}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 网络 */}
              {info.network && (
                <section className="ssi-section">
                  <div className="ssi-section-title">
                    <Globe size={13} weight="fill" /> 网络接口
                  </div>
                  <pre className="ssi-pre">{info.network}</pre>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  )
}
