import { useEffect, useRef, useState } from 'react'
import {
  ArrowsIn,
  ArrowsOut,
  Desktop,
  FolderOpen,
  Keyboard,
  Camera,
  Power,
  ArrowsClockwise,
  SlidersHorizontal,
  Plus,
  ShieldCheck
} from '@phosphor-icons/react'
import { useTerminalTabsStore } from '../stores/tabs/useTerminalTabs'
import { backend, isMock } from '../services/backend'
import { useCommands } from './layout/commands'
import { Options, directEndpoint, settings, storeSettings, dimensions, sizes } from './rdp/options'
import { inputQueue, bindInput, chord, shortcuts } from './rdp/input'
import { renderDesktop } from './rdp/render'
import Files from './rdp/Files'
import { Clock } from './ssh/Board'
import { envLabel } from './ssh/model'

const labels = {
  connecting: '连接中',
  online: '已连接',
  offline: '已断开',
  failed: '连接失败',
  password: '等待登录',
  reconnecting: '正在重连',
  mock: '模拟模式'
}
const sections = { display: '显示', resources: '本地资源', performance: '性能', advanced: '高级' }
export default function RdpDesktopWorkspace({ active, connection, sessionId, request }) {
  const root = useRef(null),
    viewport = useRef(null),
    canvas = useRef(null),
    keyboard = useRef(null)
  const live = useRef(null),
    credentials = useRef({}),
    start = useRef(Date.now())
  const [options, setOptions] = useState(() => settings(connection.id))
  const [draft, edit] = useState(options),
    [tab, choose] = useState('display')
  const [state, status] = useState('connecting'),
    [message, note] = useState('准备建立安全连接')
  const [revision, restart] = useState(0),
    [enabled, enable] = useState(true)
  const [image, frame] = useState(null),
    [latency, measure] = useState(null),
    [shared, share] = useState(false)
  const [panel, show] = useState(''),
    [area, size] = useState([0, 0]),
    [fullscreen, full] = useState(false)
  const [certificate, warn] = useState(''),
    [typing, type] = useState('')
  const endpoint = directEndpoint(connection, options)
  const skip = !!endpoint && options.skipCertificateFor === endpoint
  const online = state === 'online',
    host = connection.username + '@' + connection.host + ':' + connection.port
  const send = (...events) => live.current?.queue.send(...events)
  const focus = () => keyboard.current?.focus({ preventScroll: true })
  const toggle = (name) => show((prev) => (prev === name ? '' : name))
  function reconnect() {
    type('')
    show('')
    enable(true)
    restart((n) => n + 1)
  }
  function disconnect() {
    type('')
    enable(false)
    show('')
    status('offline')
    note('会话已断开')
  }
  function screen() {
    const task = document.fullscreenElement ? document.exitFullscreen() : root.current.requestFullscreen?.()
    if (task) task.catch(() => full(!fullscreen))
    else full(!fullscreen)
  }
  useCommands(active, { reconnect })
  useEffect(() => {
    if (request?.command === 'reconnect') reconnect()
    if (request?.command === 'fullscreen') full(true)
  }, [request])
  useEffect(() => {
    const sync = () => full(document.fullscreenElement === root.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  useEffect(() => {
    if (!active) {
      show('')
      full(false)
      if (document.fullscreenElement === root.current) document.exitFullscreen().catch(() => {})
    }
  }, [active])
  useEffect(() => {
    useTerminalTabsStore
      .getState()
      .setSessionStatus(
        sessionId,
        online
          ? 'online'
          : state === 'failed'
            ? 'failed'
            : ['connecting', 'reconnecting'].includes(state)
              ? 'connecting'
              : 'offline'
      )
  }, [sessionId, state])
  useEffect(() => {
    if (!enabled) return
    if (isMock) {
      status('mock')
      note('浏览器模拟模式不连接服务器，请使用 Nexora 桌面应用。')
      return
    }
    const id = crypto.randomUUID()
    let disposed = false,
      finished = false
    const clear = () => {
      if (live.current?.id === id) {
        live.current.queue.dispose()
        live.current = null
      }
    }
    function stop(reason, why) {
      if (disposed || finished) return
      finished = true
      clear()
      type('')
      show('')
      status(reason)
      note(why)
      void backend.rdp.disconnect(id)
    }
    function receive(e) {
      if (disposed || finished) return
      if (e.type === 'certificate') {
        warn(e.endpoint + ' · SHA-256 ' + e.sha256)
        return
      }
      if (e.type === 'closed' || e.type === 'failed') {
        stop(e.type === 'closed' ? 'offline' : 'failed', e.message)
        return
      }
      if (e.type === 'online') {
        start.current = Date.now()
        status('online')
        note('')
        share(!!e.shared)
        if (options.fullscreen || request?.command === 'fullscreen') full(true)
      } else if (e.type === 'latency') measure(e.ms)
      else if (e.type === 'reconnecting') {
        show('')
        status('reconnecting')
        note(e.message)
      } else if (e.type === 'stage') note(e.message)
    }
    status('connecting')
    note('准备建立安全连接')
    measure(null)
    share(false)
    frame(null)
    warn('')
    canvas.current.width = 0
    canvas.current.height = 0
    const timer = setTimeout(async () => {
      const secret = credentials.current
      credentials.current = {}
      if (options.gateway.trim() && !secret.gatewayPassword) {
        status('password')
        note('请输入网关凭据')
        return
      }
      const queue = inputQueue(backend.rdp, id, (reason) => stop('failed', reason))
      live.current = { id, queue, stop }
      const result = await backend.rdp.connect(
        id,
        connection.id,
        { ...options, ...dimensions(viewport.current, options), ...secret },
        receive
      )
      if (disposed || finished) {
        void backend.rdp.disconnect(id)
        return
      }
      if (!result.success) stop(result.code === 'PASSWORD' ? 'password' : 'failed', result.message)
    }, 0)
    return () => {
      disposed = true
      clearTimeout(timer)
      clear()
      void backend.rdp.disconnect(id)
    }
  }, [enabled, revision, connection.id])
  useEffect(() => {
    if (!active || !online || !live.current) return
    const current = live.current
    const unbind = bindInput(canvas.current, keyboard.current, current.queue.send)
    const halt = renderDesktop(
      canvas.current,
      backend.rdp,
      current.id,
      options.fps,
      (w, h, fps) => frame({ w, h, fps }),
      (err) => current.stop('failed', err)
    )
    focus()
    return () => {
      unbind()
      halt()
    }
  }, [active, online, options.fps])
  useEffect(() => {
    if (!active) return
    const box = viewport.current
    let timer
    const observer = new ResizeObserver(() => {
      size([box.clientWidth, box.clientHeight])
      clearTimeout(timer)
      if (online && options.resolution === 'auto' && box.clientWidth > 0)
        timer = setTimeout(() => send({ type: 'resize', ...dimensions(box, options) }), 350)
    })
    observer.observe(box)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [active, online, options.resolution, options.dpi])
  function changeResolution(resolution) {
    const next = { ...options, resolution }
    setOptions(next)
    send({ type: 'resize', ...dimensions(viewport.current, next) })
    focus()
  }
  function snapshot() {
    const a = document.createElement('a')
    a.href = canvas.current.toDataURL('image/png')
    a.download = 'Nexora-' + Date.now() + '.png'
    a.click()
  }
  function settingsPanel(section) {
    edit(options)
    choose(section)
    toggle('settings')
  }
  function submit(e) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    credentials.current = {
      password: data.get('password') || '',
      gatewayPassword: data.get('gatewayPassword') || ''
    }
    if (endpoint && certificate && e.nativeEvent.submitter?.name === 'skipCertificate') {
      const next = { ...options, skipCertificateFor: endpoint }
      storeSettings(connection.id, next)
      setOptions(next)
    }
    e.currentTarget.reset()
    reconnect()
  }
  const scale = image
    ? options.fit
      ? Math.min(area[0] / image.w, area[1] / image.h)
      : options.zoom / 100
    : 1
  return (
    <section
      ref={root}
      className={'rdp-desktop-workspace rd-work' + (active ? ' active' : '') + (fullscreen ? ' rd-full' : '')}
    >
      <div className="rd-bar">
        <div title={host}>
          <i className={'nx-ssh-dot ' + state} />
          {envLabel[connection.environment] && <b>{envLabel[connection.environment]}</b>}
          <strong>{host}</strong>
        </div>
        <button
          title="新建独立会话"
          onClick={() => useTerminalTabsStore.getState().createSshTerminal(connection)}
        >
          <Plus />
        </button>
        <select
          title="远程分辨率"
          disabled={!online}
          value={options.resolution}
          onChange={(e) => changeResolution(e.target.value)}
        >
          {sizes.map((s) => (
            <option key={s} value={s}>
              {s === 'auto'
                ? '自适应'
                : s === 'custom'
                  ? options.width + ' × ' + options.height
                  : s.replace('x', ' × ')}
            </option>
          ))}
        </select>
        <select
          title="本地画面缩放"
          value={options.fit ? 'fit' : options.zoom}
          onChange={(e) =>
            setOptions({ ...options, fit: e.target.value === 'fit', zoom: +e.target.value || options.zoom })
          }
        >
          <option value="fit">适合窗口</option>
          {[75, 100, 125, 150, 175, 200].map((n) => (
            <option key={n} value={n}>
              {n}%
            </option>
          ))}
        </select>
        <button
          disabled={!online}
          aria-pressed={panel === 'keys'}
          title="发送快捷键或文字"
          onClick={() => toggle('keys')}
        >
          <Keyboard />
          按键
        </button>
        <button
          title={shared ? '文件交换' : '设置共享目录'}
          aria-pressed={panel === 'files'}
          onClick={() => (online && shared ? toggle('files') : settingsPanel('resources'))}
        >
          <FolderOpen />
          文件
        </button>
        <button title="保存桌面截图" disabled={!online || !image} onClick={snapshot}>
          <Camera />
        </button>
        <button title="连接设置" onClick={() => settingsPanel('display')}>
          <SlidersHorizontal />
        </button>
        <button title={fullscreen ? '退出全屏' : '全屏'} onClick={screen}>
          {fullscreen ? <ArrowsIn /> : <ArrowsOut />}
        </button>
        <button title="重新连接" onClick={reconnect}>
          <ArrowsClockwise />
        </button>
        <button title="断开连接" disabled={!enabled} onClick={disconnect}>
          <Power />
        </button>
      </div>
      <div className="rd-main">
        <div ref={viewport} className="rd-viewport">
          <canvas
            ref={canvas}
            hidden={!online}
            aria-label="Windows 远程桌面"
            style={{ width: image ? image.w * scale : 0, height: image ? image.h * scale : 0 }}
          />
          <textarea
            className="rd-ime"
            ref={keyboard}
            autoCapitalize="off"
            spellCheck={false}
            aria-label="远程键盘输入"
          />
          {(!online || !image) && (
            <div className="rd-center">
              <form className="rd-card" onSubmit={submit}>
                <Desktop size={30} />
                <h3>{connection.name}</h3>
                <span>{host}</span>
                <strong>{online ? '等待桌面画面' : labels[state]}</strong>
                {message && <p role="status">{message}</p>}
                {certificate && (
                  <p>
                    可在「连接设置 → 高级」填写核实过的指纹。
                    <br />
                    {certificate}
                  </p>
                )}
                {['failed', 'password', 'offline'].includes(state) && (
                  <>
                    <input
                      type="password"
                      autoFocus
                      autoComplete="off"
                      placeholder="Windows 密码 · 留空沿用已保存凭据"
                      name="password"
                    />
                    {options.gateway.trim() && (
                      <input
                        type="password"
                        required
                        autoComplete="off"
                        name="gatewayPassword"
                        placeholder="RD Gateway 密码（仅本次）"
                      />
                    )}
                    <button className="rd-primary" type="submit">
                      连接桌面
                    </button>
                    {certificate && endpoint && !skip && (
                      <>
                        <p>跳过验证后无法确认服务器身份。此选择将保存到当前连接。</p>
                        <button type="submit" name="skipCertificate">跳过证书验证并连接</button>
                      </>
                    )}
                  </>
                )}
                {['connecting', 'reconnecting'].includes(state) && (
                  <>
                    <progress />
                    <button type="button" onClick={disconnect}>
                      取消连接
                    </button>
                  </>
                )}
              </form>
            </div>
          )}
        </div>
        {panel === 'files' && online && shared && live.current && (
          <Files id={live.current.id} close={() => show('')} />
        )}
        {panel === 'keys' && (
          <div className="rd-pop rd-keys">
            {Object.keys(shortcuts).map((name) => (
              <button
                key={name}
                onClick={() => {
                  send(...chord(name))
                  show('')
                  focus()
                }}
              >
                {name}
              </button>
            ))}
            <textarea
              placeholder="输入中文或粘贴纯文本"
              maxLength={2048}
              value={typing}
              onChange={(e) => type(e.target.value)}
            />
            <button
              className="rd-primary"
              disabled={!typing}
              onClick={() => {
                send({ type: 'text', text: typing })
                type('')
                show('')
                focus()
              }}
            >
              发送文字
            </button>
          </div>
        )}
        {panel === 'settings' && (
          <div className="rd-pop">
            <header>
              {Object.entries(sections).map(([k, label]) => (
                <button key={k} aria-pressed={tab === k} onClick={() => choose(k)}>
                  {label}
                </button>
              ))}
            </header>
            <Options connection={connection} tab={tab} value={draft} set={edit} />
            <footer>
              <button onClick={() => show('')}>取消</button>
              <button
                className="rd-primary"
                onClick={() => {
                  storeSettings(connection.id, draft)
                  setOptions(draft)
                  reconnect()
                }}
              >
                保存并重新连接
              </button>
            </footer>
          </div>
        )}
      </div>
      <footer className="rd-status">
        {skip ? <span>已跳过证书验证</span> : <ShieldCheck />}
        {labels[state]}
        <span>RDP</span>
        {online && (
          <>
            {image && (
              <>
                <span>
                  {image.w} × {image.h}
                </span>
                <span>{Math.round(scale * 100)}%</span>
                <span>{image.fps} FPS</span>
              </>
            )}
            {latency != null && <span>{latency} ms</span>}
            {active && <Clock start={start.current} />}
            <span>{options.clipboard ? '已请求剪贴板共享' : '剪贴板关闭'}</span>
          </>
        )}
      </footer>
    </section>
  )
}
