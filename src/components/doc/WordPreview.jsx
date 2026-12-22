import { useEffect, useRef, useState } from 'react'
import { renderAsync } from 'docx-preview'
import { WarningCircle } from '@phosphor-icons/react'
// Word markup is confined to an iframe with scripts, navigation and external requests disabled.
const frameHtml = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:;"><style>html,body{margin:0;min-height:100%;background:#e9edf3}body{font-family:system-ui,sans-serif}.docx-wrapper{padding:28px!important;background:#e9edf3!important}.docx-wrapper>section.docx{margin-bottom:24px!important;box-shadow:0 2px 14px #17203318!important}*{box-sizing:border-box}</style></head><body><div id="word-styles"></div><div id="word-content"></div></body></html>`
export default function WordPreview({ url }) {
  const frame = useRef(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!ready) return
    let disposed = false
    const controller = new AbortController()
    const target = frame.current?.contentDocument
    if (!target) return
    const blockLinks = (event) => {
      if (event.target.closest?.('a')) event.preventDefault()
    }
    target.addEventListener('click', blockLinks)
    void (async () => {
      const response = await fetch(url, { signal: controller.signal })
      if (!response.ok) throw new Error('无法读取 Word 文件')
      const data = await response.arrayBuffer()
      if (disposed) return
      const content = target.getElementById('word-content')
      const styles = target.getElementById('word-styles')
      if (!content || !styles) throw new Error('Word 预览容器未就绪')
      await renderAsync(data, content, styles, {
        inWrapper: true,
        breakPages: true,
        ignoreLastRenderedPageBreak: false,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        renderAltChunks: false,
        useBase64URL: true
      })
      if (!disposed) setBusy(false)
    })().catch((reason) => {
      if (!disposed) {
        setBusy(false)
        setError(reason instanceof Error ? reason.message : 'Word 预览失败')
      }
    })
    return () => {
      disposed = true
      controller.abort()
      target.removeEventListener('click', blockLinks)
    }
  }, [url, ready])
  return (
    <div className="file-word-pane">
      <div className="file-preview-controls">
        <span>Word 文档预览</span>
        <small>复杂排版可能与 Word 中略有差异</small>
      </div>
      {busy && (
        <div className="file-preview-overlay" role="status">
          <span className="file-preview-spinner" />
          正在排版文档…
        </div>
      )}
      {error && (
        <div className="file-preview-state" role="alert">
          <WarningCircle />
          <p>Word 无法显示</p>
          <small>{error}</small>
        </div>
      )}
      <iframe
        ref={frame}
        title="Word 文档内容"
        sandbox="allow-same-origin"
        srcDoc={frameHtml}
        onLoad={() => setReady(true)}
        style={{ display: error ? 'none' : 'block' }}
      />
    </div>
  )
}
