import { Fragment, useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from '@phosphor-icons/react'
import { useDialogFocus } from '../../hooks/useDialogRequest'
import { backend } from '@/services/backend'
import { reviewText } from './text-save'
import { TextLoader, LongTextEditor } from './TextLoading'
import DateTimePicker from './DateTimePicker'
import QueryDialog from '../query/QueryDialog'
import { textOf, defaultValue, inputKind, validate } from './values'

function ReferencePicker({ reference, target, choose }) {
  const [keyword, setKeyword] = useState('')
  const [list, setList] = useState([])
  useEffect(() => {
    let stale = false
    const t = setTimeout(async () => {
      const result = await backend.tables.browse({
        connectionId: target.connectionId,
        databaseName: target.databaseName,
        tableName: reference.table,
        offset: 0,
        limit: 30,
        search: { value: keyword }
      })
      if (result.token) void backend.tables.releasePage(result.token)
      if (!stale)
        setList(
          (result.rows || []).map((row) => ({
            value: row[result.fields.findIndex((f) => f.name === reference.column)],
            label: row.slice(0, 4).map(textOf).join(' · ')
          }))
        )
    }, 180)
    return () => {
      stale = true
      clearTimeout(t)
    }
  }, [keyword, reference, target])
  return (
    <>
      <input
        type="search"
        placeholder="搜索关联记录"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      <select aria-label="选择关联记录" value="" onChange={(e) => choose(String(list[+e.target.value].value))}>
        <option value="" disabled>
          选择关联记录 · 前 30 条
        </option>
        {list.map((r, i) => (
          <option key={i} value={i}>
            {r.label}
          </option>
        ))}
      </select>
    </>
  )
}

function Editor({ request: r, finish }) {
  const { field: f, value } = r
  const [text, setText] = useState(
    value == null || value?.useDefault || value instanceof Uint8Array ? '' : String(value)
  )
  const [mode, setMode] = useState(value === null && f.nullable ? 'null' : value?.useDefault ? 'default' : 'value')
  const [binary, setBinary] = useState(value instanceof Uint8Array ? value : null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const kind = binary ? 'file' : inputKind(f.type)
  const enumValues = f.type
    ?.match(/^enum\((.*)\)$/i)?.[1]
    ?.split(',')
    .map((x) => x.trim().replace(/^'|'$/g, ''))
  const date = ['date', 'datetime-local', 'time'].includes(kind)
  const FieldInfo = date ? 'div' : Fragment
  const label = f.name + ' · ' + (f.type || '未声明类型')
  const context = date ? r.context?.split('\n').filter(line => line !== label).join(' · ') : r.context
  const json = kind === 'json' || /^\s*[[{]/.test(text)
  const save = () => {
    try {
      if (mode === 'value' && kind === 'file' && !binary) throw Error('请先选择文件')
      const next = mode === 'null' ? null : mode === 'default' ? defaultValue : kind === 'file' ? binary : text
      if (kind === 'datetime-local' && typeof next === 'string' && !/(?:Z|[+-]\d\d:\d\d)$/i.test(next)) {
        const [day, time, ...extra] = next.split(/[ T]/)
        if (!day || !time || extra.length) throw Error('请输入完整的日期和时间')
        validate({ name: f.name, type: 'date' }, day)
        validate({ name: f.name, type: 'time' }, time)
      }
      validate(f, next)
      if (r.source && !r.batch && next === value) return finish(null)
      finish({ value: next })
    } catch (e) {
      setError(e.message)
    }
  }
  function format() {
    try {
      if (/(?:^|[^\d])\d{16}/.test(text)) throw Error('内容可能包含大整数，为保留精度请使用原文')
      setText(JSON.stringify(JSON.parse(text), null, 2))
      setError('')
    } catch {
      setError('请检查内容格式或大整数精度，已保留原文。')
    }
  }
  return (
    <>
      <section className={date ? 'nt-temporal' : undefined}>
        <FieldInfo>
          <strong>{label}</strong>
          <small>{context}</small>
          <select
            aria-label="字段赋值方式"
            value={mode}
            onChange={(e) => {
              setMode(e.target.value)
              setError('')
            }}
          >
            <option value="value">自定义值</option>
            {f.nullable && <option value="null">空值（NULL）</option>}
            <option value="default">数据库默认值</option>
          </select>
        </FieldInfo>
        {mode === 'value' && (
          <>
            {f.ref && <ReferencePicker reference={f.ref} target={r.target} choose={setText} />}
            {kind === 'file' ? (
              <>
                <input
                  type="file"
                  onChange={async (e) => {
                    const file = e.target.files[0]
                    if (!file) return
                    setReading(true)
                    try {
                      setBinary(new Uint8Array(await file.arrayBuffer()))
                    } catch {
                      setError('读取文件失败')
                    } finally {
                      setReading(false)
                    }
                  }}
                />
                {binary && <span>{binary.length} 字节</span>}
              </>
            ) : kind === 'boolean' || enumValues ? (
              <select value={text} onChange={(e) => setText(e.target.value)}>
                <option disabled value="">
                  请选择
                </option>
                {enumValues ? (
                  enumValues.map((v) => <option key={v}>{v}</option>)
                ) : (
                  <>
                    <option value="1">是</option>
                    <option value="0">否</option>
                  </>
                )}
              </select>
            ) : date && !/(?:Z|[+-]\d\d:\d\d)$/i.test(String(value)) ? (
              <DateTimePicker kind={kind} text={text} original={value}
                change={(next) => { setText(next); setError('') }} />
            ) : ['integer', 'decimal'].includes(kind) ? (
              <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
            ) : (
              <textarea
                rows={10}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="留空表示空字符串"
              />
            )}
            {json && <button onClick={format}>格式化 JSON</button>}
          </>
        )}
        {error && <div className="nq-error">{error}</div>}
      </section>
      <footer>
        <button onClick={() => finish(null)}>取消</button>
        <button className="nq-primary" disabled={reading} onClick={save}>
          暂存修改
        </button>
      </footer>
    </>
  )
}
export default function TableDialogs({ request: r, finish }) {
  const ref = useRef(null)
  const close = () => finish(null)
  useDialogFocus(ref, close)
  if (!['review', 'conflict', 'leave', 'cell'].includes(r.type)) return <QueryDialog request={r} finish={finish} />
  const conflict = r.type === 'conflict'
  return createPortal(
    <div
      className="confirm-dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        className="nx-q-dialog nx-q nt-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={r.title}
      >
        <header>
          <strong>{r.title}</strong>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {r.type === 'cell' ? (
          r.source ? (
            <TextLoader key={[r.source.token, r.source.i, r.source.c].join(':')} request={r} finish={finish}>
              {value => r.readOnly || value.length > 16384 ? (
                <LongTextEditor request={r} value={value} finish={finish} />
              ) : (
                <Editor request={{ ...r, value }} finish={finish} />
              )}
            </TextLoader>
          ) : typeof r.value === 'string' && r.value.length > 16384 ? (
            <LongTextEditor request={r} value={r.value} finish={finish} />
          ) : (
            <Editor request={r} finish={finish} />
          )
        ) : (
          <>
            <section>
              {r.context && (
                <div className="nq-note">
                  {r.production ? '生产环境 · ' : ''}
                  {r.context}
                </div>
              )}
              {r.summary && <strong>{r.summary}</strong>}
              {r.compact && <div className="nq-note">本次包含长文本，仅显示内容摘要，已省略 SQL。确认保存后将写入完整内容。</div>}
              {r.remove > 0 && <div className="nq-error">保存后将删除 {r.remove} 条记录，请确认所选记录。</div>}
              {conflict && (
                <p>
                  保留修改会合并数据库最新值，已修改的字段以你的输入为准。请再次核对并保存。重新加载会放弃本页全部修改。
                </p>
              )}
              {!!r.detail?.length && (
                <div className="nt-diff">
                  <table>
                    <thead>
                      <tr>
                        {['记录', '字段', '原始值', ...(conflict ? ['数据库最新值'] : []), '我的修改'].map((x) => (
                          <th key={x}>{x}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {r.detail.map((row, i) => (
                        <tr key={i}>
                          {row.map((v, j) => (
                            <td key={j}>{reviewText(v)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {r.sql && <pre>{r.sql.length > 32768 ? r.sql.slice(0, 32768) + '\n… SQL 预览已截断' : r.sql}</pre>}
            </section>
            <footer>
              {r.type === 'leave' && <button onClick={() => finish('discard')}>放弃修改</button>}
              {conflict && <button onClick={() => finish('reload')}>放弃并重新加载</button>}
              <button onClick={close}>{r.previewOnly ? '关闭' : '取消'}</button>
              {r.type === 'leave' && (
                <button className="nq-primary" onClick={() => finish('save')}>
                  保存并继续
                </button>
              )}
              {conflict && !r.missing && (
                <button className="nq-primary" onClick={() => finish('merge')}>
                  保留我的修改
                </button>
              )}
              {r.type === 'review' && !r.previewOnly && (
                <button
                  className={r.remove || r.production ? 'nq-danger' : 'nq-primary'}
                  onClick={() => finish(true)}
                >
                  确认保存
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
