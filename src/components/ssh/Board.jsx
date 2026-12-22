import { useEffect, useRef, useState } from 'react'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useTerminalTabsStore } from '../../stores/tabs/useTerminalTabs'
import { identity, loadLocal, saveLocal, commandText, elapsed } from './model'
import './ssh.css'

export function Clock({ start }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return <span>{elapsed(Math.max(0, Math.floor((now - start) / 1000)))}</span>
}
export function Modal({ title, children, close, active = true }) {
  const ref = useRef(null)
  useEffect(() => {
    const node = ref.current
    if (active) node.showModal()
    return () => node.close()
  }, [active])
  return (
    <dialog
      className="nx-ssh-dialog"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <strong>{title}</strong>
        <button aria-label="关闭" onClick={close}>
          ✕
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function Compose({ targets, initial, close }) {
  const [value, set] = useState(initial)
  const [busy, setBusy] = useState(false)
  const pending = targets.some((t) => t.pending())
  const [error, fail] = useState('')
  async function send(run) {
    setBusy(true)
    try {
      if (targets.some((t) => !t.valid() || (run && t.pending()))) {
        fail('会话发生变化或仍有未提交的输入，请先检查所有目标。')
        return
      }
      const data = commandText(value, run)
      const results = await Promise.allSettled(targets.map((t) => t.write(data)))
      const failed = targets.filter((_, i) => results[i].status === 'rejected')
      if (failed.length)
        fail('以下目标发送失败，请关闭后单独检查，避免重复执行。' + failed.map((t) => t.label).join('、'))
      else close()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={targets.length > 1 ? '同步发送 · ' + targets.length + ' 个终端' : '确认终端输入'}
      close={() => !busy && close()}
    >
      {targets.map((t) => (
        <strong key={t.id}>{t.label}</strong>
      ))}
      <textarea rows={7} autoFocus value={value} onChange={(e) => set(e.target.value)} />
      <small>
        {value.split('\n').length} 行 ·
        将写入目标当前输入位置，请先检查各终端。仅填入会去除末尾换行，多行请先整理成单行。
      </small>
      {pending && <b>检测到未提交的输入。请先回到终端完成命令或按 Ctrl+C 中断，再执行新命令。</b>}
      {error && <b>{error}</b>}
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          disabled={busy || !!error || !value.trim() || value.replace(/\n+$/, '').includes('\n')}
          onClick={() => send(false)}
        >
          仅填入
        </button>
        <button
          className="nx-run"
          disabled={busy || pending || !!error || !value.trim()}
          onClick={() => send(true)}
        >
          确认并发送回车
        </button>
      </footer>
    </Modal>
  )
}
export default function Board({ Pane, connection, sessionId, active, request }) {
  const sources = useConnectionStore((s) => s.connections).filter((c) => c.engine === 'SSH')
  const [panes, set] = useState([{ id: sessionId, connection }])
  const [current, select] = useState(sessionId)
  const [mode, show] = useState('')
  const [vertical, orient] = useState(false)
  const [zoom, max] = useState(false)
  const [focus, expand] = useState(false)
  const [ratio, size] = useState({ x: 50, y: 50 })
  const [selected, choose] = useState([])
  const [targets, send] = useState([])
  const [message, note] = useState('')
  const board = useRef(null)
  const live = useRef(new Map())
  useEffect(() => {
    useTerminalTabsStore.setState((s) => ({
      sshTerminalTabs: s.sshTerminalTabs.map((t) =>
        t.id === sessionId ? { ...t, paneCount: panes.length } : t
      )
    }))
  }, [sessionId, panes.length])
  const key = 'layout.' + connection.id
  const saved = loadLocal(key, null)
  const resolved = saved?.ids?.map((id) => sources.find((s) => s.id === id))
  const cols = panes.length > 2 || (panes.length === 2 && !vertical)
  const rows = panes.length > 2 || (panes.length === 2 && vertical)
  function split(c, v) {
    const id = crypto.randomUUID()
    set([...panes, { id, connection: c }])
    select(id)
    orient(v)
    max(false)
    show('')
  }
  function divider(axis) {
    return (
      <div
        className={'nx-divider ' + axis}
        style={{ [axis === 'x' ? 'left' : 'top']: ratio[axis] + '%' }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const r = board.current.getBoundingClientRect()
          const pos = axis === 'x' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height
          size((old) => ({ ...old, [axis]: Math.max(25, Math.min(75, pos * 100)) }))
        }}
      />
    )
  }
  useEffect(() => {
    if (!active) {
      show('')
      send([])
      expand(false)
    }
  }, [active])
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => note(''), 2200)
    return () => clearTimeout(t)
  }, [message])
  useEffect(() => {
    if (request) {
      select(sessionId)
      max(false)
    }
  }, [request])
  useEffect(() => {
    const keydown = (e) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) expand(false)
    }
    if (focus) window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [focus])
  return (
    <div
      className={'nx-board' + (focus ? ' focus' : '')}
      hidden={!active}
      ref={board}
      style={{
        gridTemplateColumns: !zoom && cols ? ratio.x + '% 1fr' : '1fr',
        gridTemplateRows: !zoom && rows ? ratio.y + '% 1fr' : '1fr'
      }}
    >
      {panes.map(({ id, connection: c }, idx) => {
        const shown = active && (!zoom || current === id)
        return (
          <div
            className={'nx-cell' + (panes.length > 1 && current === id ? ' chosen' : '')}
            key={id}
            style={{
              display: shown ? 'flex' : 'none',
              gridColumn: !zoom && panes.length === 3 && idx === 2 ? 'span 2' : undefined
            }}
            onPointerDownCapture={() => select(id)}
            onFocusCapture={() => select(id)}
          >
            <Pane
              connection={c}
              sessionId={id}
              active={shown}
              request={idx === 0 ? request : null}
              desk={{
                active: current === id && shown,
                idx,
                root: sessionId,
                live: live.current,
                count: panes.length,
                focus,
                toggleFocus: () => expand(!focus),
                zoom,
                toggleZoom: () => max(!zoom),
                layout: () => show('layout'),
                close: () => show('remove'),
                broadcast: () => {
                  choose([])
                  show('broadcast')
                }
              }}
            />
          </div>
        )
      })}
      {!zoom && cols && divider('x')}
      {!zoom && rows && divider('y')}
      {message && <div className="nx-notice">{message}</div>}
      {active && typeof mode === 'object' && mode.replace && (
        <Modal title="切换服务器" close={() => show('')}>
          将断开当前分屏并连接 {identity(mode.replace)}
          <footer>
            <button
              onClick={() => {
                const id = crypto.randomUUID()
                set(panes.map((p) => (p.id === current ? { id, connection: mode.replace } : p)))
                select(id)
                show('')
              }}
            >
              确认切换
            </button>
          </footer>
        </Modal>
      )}
      {active && mode === 'remove' && (
        <Modal title="关闭分屏" close={() => show('')}>
          {identity(panes.find((p) => p.id === current).connection)} · 将断开此会话并丢弃未保存内容。
          <footer>
            <button
              onClick={() => {
                set(panes.filter((p) => p.id !== current))
                select(sessionId)
                max(false)
                show('')
              }}
            >
              确认关闭
            </button>
          </footer>
        </Modal>
      )}
      {active && mode === 'layout' && (
        <Modal title="分屏与工作空间" close={() => show('')}>
          {panes.length < 4 || current !== sessionId ? (
            <>
              {sources.map((c) => (
                <div className="nx-line" key={c.id}>
                  <span>{identity(c)}</span>
                  {current !== sessionId && (
                    <button onClick={() => show({ replace: c })}>切换当前分屏</button>
                  )}
                  {panes.length < 4 && (
                    <button onClick={() => split(c, false)}>
                      {panes.length === 1 ? '左右分屏' : '添加分屏'}
                    </button>
                  )}
                  {panes.length === 1 && <button onClick={() => split(c, true)}>上下分屏</button>}
                </div>
              ))}
            </>
          ) : (
            <small>已打开四个终端</small>
          )}
          {panes.length === 2 && <button onClick={() => orient(!vertical)}>切换上下 / 左右</button>}
          <small>保存连接、分屏方向和比例。恢复会建立新的 SSH 会话，保留主终端。</small>
          {resolved && <small>已保存 · {resolved.map((c) => c?.name || '连接已删除').join(' / ')}</small>}
          <footer>
            <button
              disabled={panes.length !== 1 || !resolved?.length || resolved.some((c) => !c)}
              onClick={() => {
                set([panes[0], ...resolved.slice(1).map((c) => ({ connection: c, id: crypto.randomUUID() }))])
                orient(saved.vertical)
                size(saved.ratio)
                show('')
              }}
            >
              恢复布局
            </button>
            <button
              className="nx-run"
              onClick={() => {
                saveLocal(key, { ids: panes.map((p) => p.connection.id), vertical, ratio })
                note('布局已保存')
                show('')
              }}
            >
              保存当前布局
            </button>
          </footer>
        </Modal>
      )}
      {active && mode === 'broadcast' && (
        <Modal title="同步输入 · 选择在线终端" close={() => show('')}>
          {panes.map(({ id, connection: c }, i) => (
            <label key={id}>
              <input
                type="checkbox"
                disabled={!live.current.has(id)}
                checked={selected.includes(id)}
                onChange={(e) =>
                  choose(e.target.checked ? [...selected, id] : selected.filter((s) => s !== id))
                }
              />{' '}
              {i + 1} · {identity(c)}
            </label>
          ))}
          <footer>
            <button
              disabled={selected.length < 2 || selected.some((id) => !live.current.has(id))}
              onClick={() => {
                const list = selected.map((id) => live.current.get(id))
                if (list.every(Boolean)) {
                  send(list)
                  show('')
                }
              }}
            >
              下一步
            </button>
          </footer>
        </Modal>
      )}
      {active && targets.length > 0 && <Compose targets={targets} initial="" close={() => send([])} />}
    </div>
  )
}
