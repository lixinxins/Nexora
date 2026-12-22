import ExportFileResult from '../ExportFileResult'
import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from '@phosphor-icons/react'
import { useDialogFocus } from '../../hooks/useDialogRequest'
import { useOverlayLock } from '../../stores/useOverlayStore'
import { backend } from '@/services/backend'
import { valueText, download, serialize, exportCursor } from './utils/result-data'

function detail(value) {
  const text = valueText(value)
  if (/^\s*[[{]/.test(text) && !/\d{16}/.test(text)) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      /* plain text */
    }
  }
  return text
}
function BlobView({ data }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const signature = valueText(data.slice(0, 8))
    if (!/^(89504e47|ffd8ff|47494638)/i.test(signature)) return
    const link = URL.createObjectURL(new Blob([data]))
    setUrl(link)
    return () => URL.revokeObjectURL(link)
  }, [data])
  return (
    <>
      {url && <img alt="图片预览" src={url} />}
      <button type="button" onClick={() => download(new Blob([data]), 'field.bin')}>
        保存二进制文件 · {data.length} B
      </button>
      <pre>
        {valueText(data.slice(0, 4096))}
        {data.length > 4096 && '…'}
      </pre>
    </>
  )
}
export default function QueryDialog({ request, finish }) {
  useOverlayLock()
  const [scope, setScope] = useState(request.scope || 0)
  const r = request.scopes ? { ...request, ...request.scopes[scope] } : request
  const rowCount = r.count ?? r.rows?.length
  const { type, title } = r
  const [columns, setColumns] = useState(r.visible || [])
  const [text, setText] = useState(r.initial ?? '')
  const [error, setError] = useState('')
  const [format, setFormat] = useState(r.format || 'csv')
  const [target, setTarget] = useState(r.table || 'query_result')
  const [saved, setSaved] = useState(null)
  const [mode, setMode] = useState(r.value === null ? 'null' : 'value')
  const [values, setValues] = useState(() =>
    Object.fromEntries(
      (r.parameters || []).map((key) => [
        key,
        {
          value: r.previous[key] ?? '',
          kind: r.previous[key] === null ? 'null' : typeof r.previous[key] === 'number' ? 'number' : 'text'
        }
      ])
    )
  )
  const ref = useRef(null)
  const [count, setCount] = useState(null)
  const streamJob = useRef(null)
  const cancel = () => {
    if (streamJob.current) {
      streamJob.current.abort()
      r.cancelStream?.()
    } else finish(null)
  }
  useDialogFocus(ref, cancel)
  const submit = async (event) => {
    event.preventDefault()
    if (streamJob.current) return
    setError('')
    try {
      if (type === 'columns') {
        if (columns.length) finish(columns)
      } else if (type === 'params') {
        const params = {}
        for (const [key, { value, kind }] of Object.entries(values)) {
          if (
            kind === 'number' &&
            (String(value).trim() === '' ||
              !Number.isFinite(Number(value)) ||
              (Number.isInteger(Number(value)) && !Number.isSafeInteger(Number(value))))
          )
            throw Error('请输入有效数值，大整数请使用文本类型。')
          params[key] = kind === 'number' ? Number(value) : kind === 'null' ? null : value
        }
        finish(params)
      } else if (type === 'export') {
        if (!text.trim() || /[\\/]/.test(text)) throw Error('请输入有效的文件名')
        if (format === 'sql' && !target.trim()) throw Error('请指定目标表')
        if (r.stream) {
          const name = text.trim() + '.' + format
          streamJob.current = new AbortController()
          setCount(0)
          try {
            let filePath
            const n = await exportCursor(
              r, format, name, target, setCount, streamJob.current.signal, backend.exportWriter,
              (result) => { filePath = result?.filePath }
            )
            setSaved({ filePath, message: '已导出 ' + n + ' 行' })
          } catch (e) {
            if (e.name !== 'AbortError') setError(e.message + (r.scopes ? '' : ' 请关闭窗口并重新查询。'))
          } finally {
            streamJob.current = null
            setCount(null)
          }
          return
        }
        const rows = r.getRows ? await r.getRows() : r.rows
        const res = await backend.saveTextFile({
          defaultFileName: text.trim() + '.' + format,
          content: serialize(r.columns, rows, format, target, r.csv)
        })
        if (res.canceled) return
        if (!res.success) throw Error(res.message)
        setSaved(res)
      } else if (type === 'edit') finish({ value: mode === 'null' ? null : mode === 'default' ? undefined : text })
      else if (type === 'rename') {
        if (text.trim()) finish(text.trim())
      } else if (type === 'risk') {
        if (!r.strong || text === 'DROP') finish(true)
      } else cancel()
    } catch (e) {
      setError(e.message)
    }
  }
  const action = {
    columns: '应用',
    risk: '确认执行',
    edit: '暂存修改',
    rename: '确定',
    params: '执行',
    export: '导出'
  }[type]
  const adjust = (key, change) => setValues({ ...values, [key]: { ...values[key], ...change } })
  return createPortal(
    <div className="confirm-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <form className="nx-q-dialog nx-q" role="dialog" aria-label={title} aria-modal="true" onSubmit={submit}>
        <header>
          <strong>{title}</strong>
          <button type="button" aria-label="关闭" ref={ref} onClick={cancel}>
            <X />
          </button>
        </header>
        <section>
          {r.context && <div className="nq-note">{r.context}</div>}
          {type === 'params' &&
            Object.entries(values).map(([key, p]) => (
              <label key={key} className="nq-param">
                <code>{key}</code>
                <select value={p.kind} onChange={(e) => adjust(key, { kind: e.target.value })}>
                  <option value="text">文本</option>
                  <option value="number">数值</option>
                  <option value="date">日期</option>
                  <option value="null">NULL</option>
                </select>
                <input
                  disabled={p.kind === 'null'}
                  type={p.kind === 'date' ? 'date' : 'text'}
                  value={p.value}
                  onChange={(e) => adjust(key, { value: e.target.value })}
                />
              </label>
            ))}
          {type === 'risk' && (
            <>
              <pre>{r.text}</pre>
              {r.strong && (
                <label>
                  输入 DROP 以确认
                  <input value={text} onChange={(e) => setText(e.target.value)} />
                </label>
              )}
            </>
          )}
          {type === 'view' &&
            (r.value instanceof Uint8Array ? <BlobView data={r.value} /> : <pre>{detail(r.value)}</pre>)}
          {type === 'rename' && (
            <input aria-label="结果名称" maxLength={60} value={text} onChange={(e) => setText(e.target.value)} />
          )}
          {type === 'edit' && (
            <>
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="value">自定义值（留空为空字符串）</option>
                <option value="null">NULL</option>
                {r.add && <option value="default">使用默认值</option>}
              </select>
              <textarea
                rows="6"
                value={text}
                disabled={mode !== 'value'}
                onChange={(e) => setText(e.target.value)}
              />
            </>
          )}
          {type === 'columns' && (
            <>
              <button type="button" onClick={() => setColumns(r.names.map((_, i) => i))}>
                恢复全部
              </button>
              {[...columns, ...r.names.map((_, i) => i).filter((i) => !columns.includes(i))].map((c, index) => (
                <div className="nq-param" key={c}>
                  <label>
                    <input
                      type="checkbox"
                      checked={columns.includes(c)}
                      onChange={(e) =>
                        setColumns(e.target.checked ? [...columns, c] : columns.filter((x) => x !== c))
                      }
                    />
                    {r.names[c]}
                  </label>
                  <button
                    type="button"
                    disabled={!index || index >= columns.length}
                    onClick={() => {
                      const next = columns.slice()
                      next.splice(index, 1)
                      next.splice(index - 1, 0, c)
                      setColumns(next)
                    }}
                  >
                    上移
                  </button>
                </div>
              ))}
            </>
          )}
          {type === 'export' &&
            (saved ? (
              <ExportFileResult filePath={saved.filePath} message={saved.message} compact />
            ) : (
              <>
                {r.scopes && (
                  <>
                    <label>
                      导出范围
                      <select
                        value={scope}
                        disabled={count != null}
                        onChange={(e) => {
                          const next = Number(e.target.value)
                          setScope(next)
                          setError('')
                          if (r.scopes[next].stream && format === 'xml') setFormat('csv')
                        }}
                      >
                        {r.scopes.map((s, i) => (
                          <option key={s.label} value={i}>
                            {s.label}
                            {s.count != null ? ' · ' + s.count + ' 条' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {r.stream && <small>按全表筛选和搜索条件分批导出，本页搜索不会限制导出范围。</small>}
                  </>
                )}
                <label>
                  文件名
                  <input value={text} onChange={(e) => setText(e.target.value)} />
                </label>
                <label>
                  文件格式
                  <select disabled={count != null} value={format} onChange={(e) => setFormat(e.target.value)}>
                    <option value="csv">CSV</option>
                    <option value="json">JSON</option>
                    <option value="sql">SQL · INSERT</option>
                    <option value="xml" disabled={!!r.stream || rowCount >= 65536 || r.columns.length > 256}>
                      Excel XML (.xml)
                    </option>
                  </select>
                </label>
                {format === 'csv' && r.csv && (
                  <small>
                    {r.csv.encoding === 'bom' ? 'UTF-8 BOM' : 'UTF-8'} · {r.csv.header ? '包含表头' : '不含表头'} ·{' '}
                    {r.csv.delimiter === ',' ? '逗号' : r.csv.delimiter === ';' ? '分号' : '制表符'}分隔
                  </small>
                )}
                {format === 'sql' && (
                  <label>
                    目标表
                    <input value={target} onChange={(e) => setTarget(e.target.value)} />
                  </label>
                )}
                <small>
                  {r.scopes && r.stream && count == null
                    ? '每批最多 500'
                    : count != null
                      ? '已处理 ' + count
                      : r.stream
                        ? '当前已加载 ' + r.rows.length
                        : '共 ' + rowCount}{' '}
                  行 · {r.columns.length} 列
                </small>
              </>
            ))}
          {error && <div className="nq-error">{error}</div>}
        </section>
        <footer>
          <button type="button" onClick={cancel}>
            {count != null ? '停止导出' : saved || !action ? '关闭' : '取消'}
          </button>
          {action && !saved && (
            <button
              type="submit"
              className={type === 'risk' ? 'nq-danger' : 'nq-primary'}
              disabled={count != null || (r.stream && !r.scopes && !!error) || (r.strong && text !== 'DROP')}
            >
              {action}
            </button>
          )}
        </footer>
      </form>
    </div>,
    document.body
  )
}
