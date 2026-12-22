import { useEffect, useRef, useState } from 'react'
import {
  CaretLeft,
  CaretRight,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  ArrowsOut,
  WarningCircle
} from '@phosphor-icons/react'
import {
  getDocument,
  GlobalWorkerOptions,
  PasswordResponses,
  TextLayer
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
GlobalWorkerOptions.workerSrc = workerUrl
const assets = new URL('pdfjs/', new URL(import.meta.env.BASE_URL, document.baseURI)).href
export default function PdfPreview({ url, docId }) {
  const [rotation, rotate] = useState(0)
  const [search, query] = useState('')
  const [finding, progress] = useState('')
  const [outline, toc] = useState([])
  const request = useRef(0)
  useEffect(() => {
    if (!pdf) return
    let live = true
    pdf
      .getOutline()
      .then((tree) => {
        if (!live) return
        const items = []
        function visit(nodes, level) {
          for (const n of nodes || []) {
            if (n.dest) items.push({ title: '　'.repeat(level) + n.title, dest: n.dest })
            visit(n.items, level + 1)
          }
        }
        visit(tree, 0)
        toc(items)
      })
      .catch(() => {})
    return () => {
      live = false
      request.current++
    }
  }, [pdf])
  async function find() {
    const term = search.trim().toLowerCase()
    if (!pdf || !term) return
    const id = ++request.current
    try {
      for (let i = 0; i < pdf.numPages; i++) {
        const index = ((page + i) % pdf.numPages) + 1
        progress('检索 ' + (i + 1) + ' / ' + pdf.numPages)
        const content = await (await pdf.getPage(index)).getTextContent()
        if (id !== request.current) return
        if (
          content.items
            .map((item) => item.str || '')
            .join('')
            .toLowerCase()
            .includes(term)
        ) {
          setPage(index)
          progress('命中第 ' + index + ' 页')
          return
        }
      }
      progress('未找到')
    } catch {
      if (id === request.current) progress('检索失败')
    }
  }
  const [pdf, setPdf] = useState(null)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(null)
  const [width, setWidth] = useState(800)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const [passwordRequest, setPasswordRequest] = useState(null)
  const stage = useRef(null)
  const sheet = useRef(null)
  const currentScale = useRef(1)
  useEffect(() => {
    let disposed = false
    const task = getDocument({
      url,
      cMapUrl: assets + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: assets + 'standard_fonts/',
      wasmUrl: assets + 'wasm/',
      iccUrl: assets + 'iccs/'
    })
    task.onPassword = (submit, reason) => {
      if (!disposed) {
        setBusy(false)
        setPasswordRequest({ submit, incorrect: reason === PasswordResponses.INCORRECT_PASSWORD })
      }
    }
    task.promise
      .then((document) => {
        if (!disposed) {
          const saved = Number(localStorage.getItem('nx.pdf.' + docId))
          if (saved >= 1 && saved <= document.numPages) setPage(saved)
          setPdf(document)
          setPasswordRequest(null)
          setError('')
        }
      })
      .catch((reason) => {
        if (!disposed) {
          setBusy(false)
          setError(reason instanceof Error ? reason.message : 'PDF 文件无法读取')
        }
      })
    return () => {
      disposed = true
      void task.destroy()
    }
  }, [url])
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.max(100, entry.contentRect.width - 64))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!pdf) return
    let disposed = false
    localStorage.setItem('nx.pdf.' + docId, String(page))
    let render
    let text
    setBusy(true)
    setError('')
    void pdf
      .getPage(page)
      .then(async (documentPage) => {
        if (disposed || !sheet.current) return
        const natural = documentPage.getViewport({ scale: 1, rotation: documentPage.rotate + rotation })
        const scale = zoom ?? Math.min(2, width / natural.width)
        currentScale.current = scale
        const viewport = documentPage.getViewport({ scale, rotation: documentPage.rotate + rotation })
        // Limit backing pixels for very large PDF pages and high zoom levels.
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(16_000_000 / (viewport.width * viewport.height))
        )
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width * density))
        canvas.height = Math.max(1, Math.floor(viewport.height * density))
        canvas.style.width = viewport.width + 'px'
        canvas.style.height = viewport.height + 'px'
        canvas.setAttribute('aria-label', `第 ${page} 页`)
        const layer = document.createElement('div')
        layer.className = 'file-pdf-text'
        sheet.current.style.width = viewport.width + 'px'
        sheet.current.style.height = viewport.height + 'px'
        sheet.current.style.setProperty('--total-scale-factor', String(viewport.scale))
        sheet.current.replaceChildren(canvas, layer)
        render = documentPage.render({
          canvas,
          viewport,
          transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0]
        })
        await render.promise
        if (disposed) return
        text = new TextLayer({
          textContentSource: documentPage.streamTextContent(),
          container: layer,
          viewport
        })
        await text.render()
        if (!disposed) setBusy(false)
      })
      .catch((reason) => {
        if (!disposed) {
          setBusy(false)
          setError(reason instanceof Error ? reason.message : '此页无法显示')
        }
      })
    return () => {
      disposed = true
      render?.cancel()
      text?.cancel()
    }
  }, [pdf, page, zoom, width, rotation])
  const submitPassword = () => {
    if (!passwordRequest || !password) return
    passwordRequest.submit(password)
    setPassword('')
    setPasswordRequest(null)
    setBusy(true)
  }
  return (
    <div className="file-preview-pane">
      <div className="file-preview-controls" style={{ overflowX: 'auto' }}>
        {outline.length > 0 && (
          <select
            style={{ maxWidth: 160 }}
            aria-label="目录"
            value=""
            onChange={async (e) => {
              try {
                const dest = outline[Number(e.target.value)].dest
                const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
                const n = typeof target[0] === 'number' ? target[0] : await pdf.getPageIndex(target[0])
                setPage(n + 1)
              } catch {
                progress('目录位置不可用')
              }
            }}
          >
            <option value="" disabled>
              文档目录
            </option>
            {outline.map((item, i) => (
              <option key={i} value={i}>
                {item.title}
              </option>
            ))}
          </select>
        )}
        <input
          style={{ width: 110 }}
          placeholder="搜索 PDF"
          value={search}
          onChange={(e) => {
            request.current++
            progress('')
            query(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') find()
          }}
        />
        <button disabled={!pdf || !search.trim()} onClick={find}>
          查找下一页
        </button>
        {finding && (
          <button
            onClick={() => {
              request.current++
              progress('')
            }}
          >
            {finding} ×
          </button>
        )}
        <button onClick={() => rotate((rotation + 90) % 360)}>旋转</button>
        <button
          aria-label="上一页"
          title="上一页"
          disabled={!pdf || page <= 1}
          onClick={() => setPage((current) => current - 1)}
        >
          <CaretLeft />
        </button>
        <label className="file-pdf-page-number">
          第{' '}
          <input
            aria-label="PDF 页码"
            type="number"
            min={1}
            max={pdf?.numPages || 1}
            value={page}
            disabled={!pdf}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (pdf && Number.isInteger(next) && next >= 1 && next <= pdf.numPages) setPage(next)
            }}
          />{' '}
          页 / {pdf?.numPages || '—'}
        </label>
        <button
          aria-label="下一页"
          title="下一页"
          disabled={!pdf || page >= pdf.numPages}
          onClick={() => setPage((current) => current + 1)}
        >
          <CaretRight />
        </button>
        <i />
        <button
          aria-label="缩小"
          title="缩小"
          disabled={!pdf}
          onClick={() => setZoom((current) => Math.max(0.25, (current ?? currentScale.current) - 0.25))}
        >
          <MagnifyingGlassMinus />
        </button>
        <span>{zoom === null ? '适应宽度' : Math.round(zoom * 100) + '%'}</span>
        <button
          aria-label="放大"
          title="放大"
          disabled={!pdf}
          onClick={() => setZoom((current) => Math.min(4, (current ?? currentScale.current) + 0.25))}
        >
          <MagnifyingGlassPlus />
        </button>
        <button disabled={!pdf} onClick={() => setZoom(null)}>
          <ArrowsOut />
          适应宽度
        </button>
        <small role="status">{busy ? '正在渲染…' : '可选择并复制文字'}</small>
      </div>
      <div ref={stage} className="file-pdf-stage">
        {passwordRequest && (
          <div className="file-preview-state">
            <p>{passwordRequest.incorrect ? '密码不正确，请重试' : '此 PDF 需要密码'}</p>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                submitPassword()
              }}
            >
              <input
                autoFocus
                aria-label="PDF 密码"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button type="submit">打开</button>
            </form>
          </div>
        )}
        {error && (
          <div className="file-preview-state" role="alert">
            <WarningCircle />
            <p>PDF 无法显示</p>
            <small>{error}</small>
          </div>
        )}
        <div ref={sheet} className="file-pdf-sheet" style={{ display: pdf && !error ? 'block' : 'none' }} />
      </div>
    </div>
  )
}
