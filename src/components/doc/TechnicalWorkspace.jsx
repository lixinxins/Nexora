import { StreamLanguage, foldGutter, foldKeymap } from '@codemirror/language'
import { json } from '@codemirror/lang-json'
import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { python } from '@codemirror/legacy-modes/mode/python'
import { java } from '@codemirror/legacy-modes/mode/clike'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { rust } from '@codemirror/legacy-modes/mode/rust'
import { css } from '@codemirror/legacy-modes/mode/css'
import { useState, useMemo, useEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap } from '@codemirror/search'
import { sql } from '@codemirror/lang-sql'
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language'
import Papa from 'papaparse'
import { backend } from '@/services/backend'
import { useCommands } from '../layout/commands'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useDocTabsStore } from '../../stores/tabs/useDocTabs'
import { useToast } from '../../contexts/ToastContext'
import { library } from './document-storage'
import { sendSql } from './DocumentLibrary'
import { store } from './LibraryNav'
import { format } from 'sql-formatter'

function language(ext) {
  const parser = {
    sql,
    json,
    js: javascript,
    ts: () => javascript({ typescript: true }),
    html,
    xml,
    yml: yaml,
    yaml
  }[ext]
  if (parser) return parser()
  const stream = {
    sh: shell,
    py: python,
    java,
    toml,
    ini: properties,
    conf: properties,
    properties,
    rs: rust,
    css
  }[ext]
  return stream ? StreamLanguage.define(stream) : []
}
function NodeView({ name, value, root = false }) {
  const [open, toggle] = useState(root)
  const [count, more] = useState(100)
  if (!value || typeof value !== 'object')
    return (
      <div>
        <b>{name}</b> {JSON.stringify(value)}
      </div>
    )
  const keys = Object.keys(value)
  return (
    <details open={open} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        {name} · {Array.isArray(value) ? '数组' : '对象'} ({keys.length})
      </summary>
      {open && keys.slice(0, count).map((k) => <NodeView name={k} key={k} value={value[k]} />)}
      {open && count < keys.length && <button onClick={() => more(count + 100)}>展开更多</button>}
    </details>
  )
}
function JsonTree({ content }) {
  const parsed = useMemo(() => {
    try {
      return { value: JSON.parse(content) }
    } catch (e) {
      return { error: e.message }
    }
  }, [content])
  return <div className="ld-tree">{parsed.error || <NodeView root name="JSON" value={parsed.value} />}</div>
}
function Grid({ rows, update }) {
  const [query, set] = useState('')
  const [sort, order] = useState(null)
  const parent = useRef(null)
  const lines = useMemo(() => {
    const list = rows
      .map((r, i) => i)
      .slice(1)
      .filter((i) => !query || rows[i].some((v) => String(v).toLowerCase().includes(query.toLowerCase())))
    if (sort)
      list.sort(
        (a, b) =>
          sort.dir *
          String(rows[a][sort.col] ?? '').localeCompare(String(rows[b][sort.col] ?? ''), 'zh', {
            numeric: true
          })
      )
    return list
  }, [rows, query, sort])
  const v = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parent.current,
    estimateSize: () => 32,
    overscan: 8
  })
  const cols = useMemo(
    () =>
      Math.min(
        150,
        rows.reduce((n, r) => Math.max(n, r.length), 0)
      ),
    [rows]
  )
  const style = { gridTemplateColumns: '52px repeat(' + cols + ',155px)' }
  function row(i, top) {
    return (
      <div key={i} className="ld-cells" style={{ ...style, top }}>
        <b>{i + 1}</b>
        {Array.from({ length: cols }, (_, c) =>
          i === 0 ? (
            <button
              title="排序"
              key={c}
              onClick={() => order({ col: c, dir: sort?.col === c ? -sort.dir : 1 })}
            >
              {rows[0]?.[c] || '列 ' + (c + 1)}
              {sort?.col === c ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}
            </button>
          ) : update ? (
            <input
              key={c}
              defaultValue={rows[i][c] ?? ''}
              onBlur={(e) => {
                if (e.target.value !== (rows[i][c] ?? '')) update(i, c, e.target.value)
              }}
            />
          ) : (
            <span key={c} title={rows[i][c]}>
              {rows[i][c]}
            </span>
          )
        )}
      </div>
    )
  }
  return (
    <>
      <div className="ld-controls">
        <input placeholder="筛选行…" value={query} onChange={(e) => set(e.target.value)} />
        {lines.length} 行 · {cols} 列 · 首行作为表头{update ? ' · 编辑后请保存' : ''}
      </div>
      <div ref={parent} className="ld-table">
        {row(0, 0)}
        <div style={{ position: 'relative', height: v.getTotalSize() }}>
          {v.getVirtualItems().map((item) => row(lines[item.index], item.start))}
        </div>
      </div>
    </>
  )
}
function Code({ tab, ext, readOnly }) {
  const el = useRef(null)
  const view = useRef(null)
  useEffect(() => {
    const cm = new EditorView({
      parent: el.current,
      state: EditorState.create({
        doc: tab.content,
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          syntaxHighlighting(defaultHighlightStyle),
          language(ext),
          foldGutter(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap]),
          EditorState.readOnly.of(readOnly),
          EditorState.lineSeparator.of(tab.content.includes('\r\n') ? '\r\n' : '\n'),
          EditorView.updateListener.of((e) => {
            if (e.docChanged) {
              const value = e.state.sliceDoc()
              if (store().docTabs.find((d) => d.id === tab.id)?.content !== value)
                store().updateDocContent(tab.id, value)
            }
          })
        ]
      })
    })
    view.current = cm
    return () => {
      cm.destroy()
      view.current = null
    }
  }, [tab.id, ext, readOnly])
  useEffect(() => {
    const cm = view.current
    if (cm && cm.state.sliceDoc() !== tab.content)
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: tab.content } })
  }, [tab.content])
  useEffect(() => {
    if (tab.jump) {
      const cm = view.current
      cm.dispatch({
        selection: { anchor: cm.state.doc.line(Math.min(cm.state.doc.lines, tab.jump.line)).from },
        scrollIntoView: true
      })
    }
  }, [tab.jump])
  return <div className="ld-code" ref={el} />
}
export default function TechnicalWorkspace({ tab }) {
  const ext = tab.ext || tab.fileName?.split('.').pop().toLowerCase()
  const csv = ['csv', 'tsv'].includes(ext)
  const [mode, change] = useState(csv && !tab.jump ? 'table' : 'source')
  const [sheet, pick] = useState(0)
  const [offsets, go] = useState([0])
  const [data, set] = useState(null)
  useEffect(() => {
    if (tab.jump) change('source')
  }, [tab.jump])
  const [err, error] = useState('')
  const [saving, busy] = useState(false)
  const [conflict, warn] = useState('')
  const connections = useConnectionStore((s) => s.connections)
  const draft = useDocTabsStore((s) => s.draftStatus[tab.id])
  const { showToast } = useToast()
  const parsed = useMemo(
    () =>
      csv && mode === 'table' ? Papa.parse(tab.content, { delimiter: ext === 'tsv' ? '\t' : ',' }) : null,
    [tab.content, mode, csv]
  )
  useEffect(() => {
    let alive = true
    if (tab.kind === 'code') return
    set(null)
    error('')
    library(tab.kind === 'large' ? 'page' : 'sheet', {
      fileToken: tab.fileToken,
      filePath: tab.filePath,
      offset: offsets.at(-1),
      sheet
    })
      .then((v) => {
        if (alive) set(v)
      })
      .catch((e) => {
        if (alive) error(e.message)
      })
    return () => {
      alive = false
    }
  }, [tab.id, offsets, sheet])
  useEffect(() => {
    if (!tab.filePath || tab.kind !== 'code') return
    let alive = true
    const check = () =>
      library('version', { fileToken: tab.fileToken, filePath: tab.filePath })
        .then((v) => {
          if (alive) warn(v !== tab.fileVersion ? '磁盘文件已修改，请另存为或重新打开' : '')
        })
        .catch(() => {
          if (alive) warn('源文件已移动或需重新授权')
        })
    check()
    window.addEventListener('focus', check)
    return () => {
      alive = false
      window.removeEventListener('focus', check)
    }
  }, [tab.filePath, tab.fileVersion])
  async function save(saveAs = false) {
    if (saving || tab.kind !== 'code') return
    busy(true)
    try {
      const result = backend.markdown
        ? await backend.markdown.save({
            code: true,
            title: tab.fileName || tab.title,
            content: tab.content,
            filePath: tab.filePath,
            fileVersion: tab.fileVersion,
            saveAs
          })
        : await backend.saveTextFile({ defaultFileName: tab.title, content: tab.content })
      if (result.canceled) return
      if (!result.success) throw Error(result.message)
      if (result.filePath) store().markDocSaved(tab.id, tab.content, result.filePath, result.fileVersion)
      showToast('success', '已保存')
    } catch (e) {
      showToast('error', e.message)
    } finally {
      busy(false)
    }
  }
  useCommands(tab.kind === 'code', { save: () => save(), saveAs: () => save(true) })
  useEffect(() => {
    function key(e) {
      if (tab.kind === 'code' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        e.stopImmediatePropagation()
        save(e.shiftKey)
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  const edit = (value) => store().updateDocContent(tab.id, value)
  return (
    <section className="ld-library doc-workspace-container active">
      <header className="ld-toolbar">
        <strong>{tab.title}</strong>
        {tab.kind === 'code' && (
          <>
            {ext === 'sql' && (
              <select
                value=""
                onChange={(e) => {
                  const c = connections.find((c) => String(c.id) === e.target.value)
                  if (c) sendSql(tab.content, c)
                }}
              >
                <option value="">发送到查询编辑器…</option>
                {connections
                  .filter((c) => !['SSH', 'RDP'].includes(c.engine))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            )}
            {['json', 'sql'].includes(ext) && (
              <button
                onClick={() => {
                  try {
                    edit(
                      ext === 'json' ? JSON.stringify(JSON.parse(tab.content), null, 2) : format(tab.content)
                    )
                  } catch (e) {
                    showToast('error', e.message)
                  }
                }}
              >
                格式化
              </button>
            )}
            {(csv || ext === 'html' || ext === 'json') && (
              <button onClick={() => change(mode === 'source' ? 'table' : 'source')}>
                {mode === 'source' ? '预览' : '源码'}
              </button>
            )}
            <button onClick={() => save(true)}>另存为</button>
            <button className="primary" disabled={saving} onClick={() => save()}>
              保存
            </button>
          </>
        )}
        {tab.kind === 'large' && (
          <>
            <button disabled={offsets.length === 1} onClick={() => go(offsets.slice(0, -1))}>
              上一段
            </button>
            <button disabled={!data || data.next >= tab.fileSize} onClick={() => go([...offsets, data.next])}>
              下一段
            </button>
          </>
        )}
      </header>
      {conflict && <p role="alert">{conflict}</p>}
      {tab.kind === 'code' ? (
        parsed ? (
          <>
            {!!parsed.errors.length && <p role="alert">CSV 格式异常，请切换到源码修正</p>}
            <Grid
              rows={parsed.data}
              update={
                parsed.errors.length
                  ? null
                  : (r, c, value) => {
                      const rows = parsed.data.map((row) => row.slice())
                      rows[r][c] = value
                      edit(
                        Papa.unparse(rows, {
                          delimiter: parsed.meta.delimiter,
                          newline: parsed.meta.linebreak
                        })
                      )
                    }
              }
            />
          </>
        ) : mode !== 'source' && ext === 'json' ? (
          <JsonTree content={tab.content} />
        ) : mode !== 'source' && ext === 'html' ? (
          <iframe
            sandbox=""
            style={{ flex: 1, background: 'white' }}
            title="静态预览"
            srcDoc={
              '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">' +
              tab.content
            }
          />
        ) : (
          <Code tab={tab} ext={ext} readOnly={ext === 'log'} />
        )
      ) : err ? (
        <p role="alert">{err}</p>
      ) : !data ? (
        <div className="ld-empty">
          <progress />
          <p>正在读取文件…</p>
        </div>
      ) : tab.kind === 'sheet' ? (
        <>
          <Grid key={sheet} rows={data.rows} />
          <div className="ld-controls">
            {data.names.map((name, i) => (
              <button key={i} onClick={() => pick(i)} className={sheet === i ? 'on' : ''}>
                {name}
              </button>
            ))}
            共 {data.height} 行 × {data.width} 列
            {(data.height > 20000 || data.width > 150) && ' · 预览上限 20000 行 × 150 列'}
          </div>
        </>
      ) : (
        <Code key={offsets.at(-1)} tab={{ ...tab, content: data.content }} ext={ext} readOnly />
      )}
      <footer>
        {ext?.toUpperCase()}　
        {tab.kind === 'large'
          ? '只读 · 按 128 KB 分段读取'
          : tab.kind === 'sheet' || ext === 'log'
            ? '只读预览'
            : draft === 'saving'
              ? '正在保存草稿…'
              : draft === 'error'
                ? '草稿保存失败'
                : tab.content === tab.savedContent
                  ? '已保存到磁盘'
                  : '本地草稿'}
        {tab.kind === 'large' && data && <progress value={data.next} max={tab.fileSize} />}
      </footer>
    </section>
  )
}
