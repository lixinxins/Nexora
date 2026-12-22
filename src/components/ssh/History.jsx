import { useEffect, useState } from 'react'
import { Modal } from './Board'
import { elapsed } from './model'
export function record(log, data) {
  if (!log.enabled) return
  const time = Date.now() - log.start
  const last = log.frames.at(-1)
  if (last && time - last.time < 100 && last.data.length < 16384) last.data += data
  else log.frames.push({ time, data })
  log.bytes += data.length
  if (log.bytes > 2000000 || log.frames.length > 10000) {
    const removed = log.frames.splice(0, Math.max(1, Math.ceil(log.frames.length / 8)))
    log.bytes -= removed.reduce((a, b) => a + b.data.length, 0)
    log.trimmed = true
  }
}
export function download(text) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = 'terminal-' + Date.now() + '.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
export function History({ log, close }) {
  const [frames] = useState(() => log.frames.map((f) => ({ ...f })))
  const [index, set] = useState(frames.length)
  const [play, start] = useState(false)
  const [speed, rate] = useState(1)
  useEffect(() => {
    if (!play || index >= frames.length) return
    const id = setTimeout(
      () => set(index + 1),
      Math.min(3000, frames[index].time - (frames[index - 1]?.time || 0)) / speed
    )
    return () => clearTimeout(id)
  }, [index, play, speed, frames])
  const render = (i, limit = Infinity) => {
    let size = 0,
      start = i
    while (start > 0 && size < limit) {
      size += frames[--start].data.length
    }
    return frames
      .slice(start, i)
      .map((f) => f.data)
      .join('')
      .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|$))/g, '')
  }
  return (
    <Modal title="会话输出回放" close={close}>
      <small>
        仅本次会话内存记录，可能包含敏感信息。{log.trimmed ? '已截去较早内容。' : ''}
        文本回放会跳过长时间空闲。
      </small>
      <pre
        ref={(node) => {
          if (node) node.scrollTop = node.scrollHeight
        }}
      >
        {render(index, 48000).slice(-48000)}
      </pre>
      <input type="range" min="0" max={frames.length} value={index} onChange={(e) => set(+e.target.value)} />
      <footer>
        {elapsed(Math.floor((frames[index - 1]?.time || 0) / 1000))}
        <select value={speed} onChange={(e) => rate(+e.target.value)}>
          {[1, 2, 4].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            if (index === frames.length) {
              set(0)
              start(true)
            } else start(!play)
          }}
        >
          {play && index < frames.length ? '暂停' : '播放'}
        </button>
        <button onClick={() => download(render(frames.length))}>导出文本</button>
      </footer>
    </Modal>
  )
}
