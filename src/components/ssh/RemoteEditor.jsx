import { useState, useRef, useEffect } from 'react'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap, openSearchPanel } from '@codemirror/search'
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language'
import { backend } from '@/services/backend'
import { Modal } from './Board'

const config = StreamLanguage.define({
  token(s) {
    if (s.eatSpace()) return null
    if (s.match(/^(#|\/\/).*/)) return 'comment'
    if (s.match(/^("(?:\\.|[^"\\])*"|'[^']*')/)) return 'string'
    if (s.match(/^[\w.-]+(?=\s*[:=])/)) return 'propertyName'
    if (s.match(/^(true|false|null|if|then|fi|else|for|do|done|export|function|return)\b/)) return 'keyword'
    if (s.match(/^\d+(\.\d+)?/)) return 'number'
    s.next()
    return null
  }
})
function Text({ text, change, view }) {
  const ref = useRef(null)
  useEffect(() => {
    const editor = new EditorView({
      parent: ref.current,
      doc: text,
      extensions: [
        lineNumbers(),
        history(),
        keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
        config,
        syntaxHighlighting(defaultHighlightStyle),
        EditorState.tabSize.of(2),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) change(true)
        })
      ]
    })
    view.current = editor
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [])
  return <div className="nx-cm" ref={ref} />
}
export default function RemoteEditor({
  active,
  sessionId,
  entry,
  close,
  refresh,
  online,
  download,
  dirtyChanged
}) {
  const [file, set] = useState(null),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const [tail, follow] = useState(false),
    [filter, query] = useState(''),
    [dirty, change] = useState(false)
  const [backup, check] = useState(true),
    [review, compare] = useState(null),
    [discard, ask] = useState(false)
  const [message, note] = useState('')
  const view = useRef(null),
    seq = useRef(0),
    end = useRef(null)
  const call = (input) => backend.ssh.fileAction(sessionId, { path: entry.path, ...input })
  async function read(options = {}) {
    const token = ++seq.current
    wait(true)
    fail('')
    note('')
    const res = await call({ op: 'read', ...options })
    if (token !== seq.current) return
    wait(false)
    if (!res.success) {
      fail(res.message)
      follow(false)
      return
    }
    set({ ...res, readToken: token })
    change(false)
  }
  useEffect(() => {
    read()
    return () => {
      seq.current++
    }
  }, [])
  useEffect(() => {
    dirtyChanged(dirty)
    return () => dirtyChanged(false)
  }, [dirty])
  useEffect(() => {
    if (!active || !tail || !online || busy) return
    end.current?.scrollIntoView({ block: 'nearest' })
    const id = setTimeout(() => read({ tail: true, page: true }), 2000)
    return () => clearTimeout(id)
  }, [tail, online, busy, active])
  function prepare() {
    const eol = file.content.includes('\r\n') ? '\r\n' : '\n'
    const content = view.current.state.doc.toString().replaceAll('\n', eol)
    const before = file.content.split(/\r?\n/),
      after = content.split(/\r?\n/)
    const diff = []
    for (let i = 0; i < Math.max(before.length, after.length) && diff.length < 100; i++) {
      if (before[i] !== after[i]) diff.push(i + 1 + ' − ' + (before[i] ?? '') + '\n  + ' + (after[i] ?? ''))
    }
    compare({ content, diff: diff.join('\n').slice(0, 64000) })
  }
  async function save() {
    wait(true)
    fail('')
    const res = await call({ op: 'save', content: review.content, version: file.version, backup })
    wait(false)
    if (!res.success) {
      fail(res.message)
      return
    }
    set({
      ...file,
      version: res.version,
      content: review.content,
      size: res.size ?? new TextEncoder().encode(review.content).length
    })
    change(false)
    compare(null)
    const saved = res.backup ? '已保存，备份位于 ' + res.backup : '已保存'
    note(res.warning ? saved + '。' + res.warning : saved)
    refresh()
  }
  const dismiss = () => {
    if (busy && review) return
    if (review) compare(null)
    else if (dirty) ask(true)
    else close()
  }
  const page = (offset) => {
    follow(false)
    read({ offset, page: true })
  }
  return (
    <Modal active={active} title={entry.path} close={dismiss}>
      {error && <b>{error}</b>}
      {message && <small>{message}</small>}
      {busy && <small>正在{review ? '保存' : '读取'}…</small>}
      {file && (
        <small>
          {file.size.toLocaleString()} B · {file.encoding ?? (file.utf8 ? 'UTF-8' : '编码未识别')} ·{' '}
          {file.version ? '文本编辑' : '只读预览 · ' + file.offset + ' – ' + file.end + ' B'}
          {dirty ? ' · 未保存' : ''}
        </small>
      )}
      {file?.version ? (
        <div hidden={!!review} inert={busy}>
          <Text key={file.readToken} text={file.content} view={view} change={change} />
        </div>
      ) : (
        file && (
          <>
            <input placeholder="仅过滤当前片段" value={filter} onChange={(e) => query(e.target.value)} />
            <pre
              ref={(node) => {
                if (node && tail) node.scrollTop = node.scrollHeight
              }}
            >
              {file.content
                .split('\n')
                .filter((line) => line.includes(filter))
                .join('\n')}
              <span ref={end} />
            </pre>
          </>
        )
      )}
      {review && (
        <>
          <small>
            按行对比，最多显示前 100 处变化。保存将以新文件替换原路径，扩展属性及硬链接关系可能变化。服务器不支持覆盖时，原路径会短暂不可用。
          </small>
          <pre>{review.diff || '内容一致'}</pre>
          <label>
            <input type="checkbox" checked={backup} onChange={(e) => check(e.target.checked)} />{' '}
            同目录创建备份
          </label>
          <footer>
            <button disabled={busy} onClick={() => compare(null)}>
              返回编辑
            </button>
            <button
              className="nx-run"
              disabled={!online || busy || review.content === file.content}
              onClick={save}
            >
              确认保存
            </button>
          </footer>
        </>
      )}
      {!review && (
        <footer>
          {file?.version ? (
            <>
              <button onClick={() => openSearchPanel(view.current)}>查找替换</button>
              <button
                disabled={dirty || busy || !online}
                onClick={() => {
                  follow(true)
                  read({ tail: true, page: true })
                }}
              >
                追踪末尾
              </button>
              <button className="nx-run" disabled={!dirty || !online || busy} onClick={prepare}>
                对比并保存
              </button>
            </>
          ) : (
            file && (
              <>
                <button disabled={busy || !online} onClick={() => page(0)}>
                  开头
                </button>
                <button
                  disabled={busy || !file.offset || !online}
                  onClick={() => page(Math.max(0, file.offset - 131072))}
                >
                  上一段
                </button>
                <button disabled={busy || file.end >= file.size || !online} onClick={() => page(file.end)}>
                  下一段
                </button>
                <button
                  disabled={busy || !online}
                  onClick={() => {
                    follow(false)
                    read({ page: true, tail: true })
                  }}
                >
                  末尾
                </button>
                <button
                  disabled={busy || !online}
                  onClick={() => {
                    if (!tail) read({ page: true, tail: true })
                    follow(!tail)
                  }}
                >
                  {tail ? '暂停追踪' : '追踪末尾'}
                </button>
              </>
            )
          )}
          <button
            disabled={busy || !online || dirty}
            onClick={() => {
              follow(false)
              read()
            }}
          >
            重新读取
          </button>
          <button
            disabled={busy || !online || dirty}
            onClick={() => {
              close()
              download(entry)
            }}
          >
            下载完整文件
          </button>
        </footer>
      )}
      {discard && (
        <footer>
          放弃未保存的修改？<button onClick={() => ask(false)}>继续编辑</button>
          <button onClick={close}>放弃并关闭</button>
        </footer>
      )}
    </Modal>
  )
}
