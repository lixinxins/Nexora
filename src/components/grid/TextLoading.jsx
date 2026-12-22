import { useEffect, useState } from 'react'
import { textSegments } from './text-segments'
import { defaultValue, validate } from './values'
import { backend } from '@/services/backend'

export function TableProgress({ stop, saving }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  const label = saving?.label || (stop ? '正在加载表数据' : '正在搜索长文本')
  return (
    <div className="nx-q nt-notice nt-progress" role="status">
      {label} · {seconds} 秒
      {saving?.percent != null && <span>{saving.percent}%</span>}
      <progress aria-label={label} value={saving?.percent} max="100" />
      {stop && <button onClick={stop}>停止加载</button>}
    </div>
  )
}

const empty = { rows: new Map(), busy: false }
export function useTextMatches(page, term, column, setError) {
  const [result, setResult] = useState(empty)
  useEffect(() => {
    if (!term) return setResult(empty)
    const cells = []
    page.rows.forEach((row, i) => row.forEach((v, c) => {
      if (v?.deferred === 'text' && (!column || page.fields[c].name === column)) cells.push([i, c])
    }))
    if (!cells.length) return setResult(empty)
    let active = true
    setResult({ rows: new Map(), busy: true })
    const timer = setTimeout(async () => {
      const data = await backend.tables.readCells(page.token, [], [], { findText: term, cells })
      if (!active) return
      const rows = new Map()
      if (!data.success) setError(data.message)
      else for (const [i, c] of data.matches) {
        if (!rows.has(i)) rows.set(i, [])
        rows.get(i).push(c)
      }
      setResult({ rows, busy: false })
    }, 200)
    return () => { active = false; clearTimeout(timer) }
  }, [page.rows, page.token, page.fields, column, term, setError])
  return result
}

export function TextLoader({ request, finish, children }) {
  const [value, setValue] = useState(null)
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const { token, i, c } = request.source
    async function read() {
      const parts = []
      let offset = 0
      while (active) {
        const data = await backend.tables.readCells(token, [i], [c], { textOffset: offset })
        if (!active) return
        if (!data.success) throw Error(data.message)
        if (typeof data.chunk !== 'string' || data.end <= offset || data.end > data.total)
          throw Error('读取的文本不完整，请刷新后重试')
        parts.push(data.chunk)
        offset = data.end
        setPercent(Math.floor(100 * offset / data.total))
        if (offset === data.total) {
          setValue(parts.join(''))
          return
        }
      }
    }
    read().catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [request.source])
  if (value !== null) return children(value)
  return (
    <>
      <section role="status">
        <strong>{request.field.name}</strong>
        {error ? <div className="nq-error">{error}</div> : (
          <div className="nt-progress">
            正在读取长文本 · {percent}%
            <progress aria-label="读取长文本" value={percent} max="100" />
          </div>
        )}
      </section>
      <footer><button onClick={() => finish(null)}>{error ? '关闭' : '取消'}</button></footer>
    </>
  )
}

export function LongTextEditor({ request, value, finish }) {
  const { field, readOnly } = request
  const [parts, setParts] = useState(() => textSegments(value))
  const [index, setIndex] = useState(0)
  const [mode, setMode] = useState('value')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  function save() {
    try {
      const next = mode === 'null' ? null : mode === 'default' ? defaultValue : parts.join('')
      if (next === value && !request.batch) return finish(null)
      validate(field, next)
      finish({ value: next })
    } catch (e) {
      setError(e.message)
    }
  }
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(parts.join(''))
      setCopied(true)
    } catch {
      setError('复制失败，请检查剪贴板权限')
    }
  }
  return (
    <>
      <section className="nt-long-text">
        <div className="nt-text-actions">
          <strong>{field.name} · {field.type}</strong>
          {!readOnly && (
            <select aria-label="字段赋值方式" value={mode} onChange={e => { setMode(e.target.value); setError('') }}>
              <option value="value">自定义值</option>
              {field.nullable && <option value="null">空值（NULL）</option>}
              <option value="default">数据库默认值</option>
            </select>
          )}
        </div>
        {request.batch && <strong>{request.context}</strong>}
        {mode === 'value' && (
          <>
            <div className="nt-text-actions">
              {parts.length > 1 && (
                <>
                  <button disabled={!index} onClick={() => setIndex(index - 1)}>上一段</button>
                  <span>第 {index + 1} / {parts.length} 段</span>
                  <button disabled={index + 1 === parts.length} onClick={() => setIndex(index + 1)}>下一段</button>
                </>
              )}
              <button onClick={copyAll}>{copied ? '已复制全文' : '复制全文'}</button>
            </div>
            <textarea key={index} aria-label="长文本内容" spellCheck={false} autoCorrect="off"
              readOnly={readOnly} value={parts[index]}
              onChange={e => {
                const next = parts.slice()
                const raw = e.target.value
                next[index] = parts[index].includes('\r\n') ? raw.replaceAll('\n', '\r\n') : raw
                setParts(next)
                setError('')
                setCopied(false)
              }} />
            {!readOnly && parts.length > 1 && <small>切换段落会保留修改，暂存时合并全文。</small>}
          </>
        )}
        {error && <div className="nq-error">{error}</div>}
      </section>
      <footer>
        <button onClick={() => finish(null)}>{readOnly ? '关闭' : '取消'}</button>
        {!readOnly && <button className="nq-primary" onClick={save}>暂存修改</button>}
      </footer>
    </>
  )
}
