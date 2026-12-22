import { convertFileSrc } from '@tauri-apps/api/core'
import { backend } from '@/services/backend'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowClockwise,
  ArrowSquareOut,
  FolderOpen,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  ArrowsOut,
  WarningCircle
} from '@phosphor-icons/react'
import { documentKindLabels } from '@/shared/document-files'
import { useToast } from '../../contexts/ToastContext'
import DocumentIcon from './DocumentIcon'
import '../../styles/components/file-preview.css'
const PdfPreview = lazy(() => import('./PdfPreview'))
const WordPreview = lazy(() => import('./WordPreview'))
const sizeLabel = (size) =>
  size === undefined
    ? ''
    : size < 1024
      ? `${size} B`
      : size < 1024 * 1024
        ? `${(size / 1024).toFixed(1)} KB`
        : `${(size / 1024 / 1024).toFixed(1)} MB`
function ImagePreview({ url, title }) {
  const [zoom, setZoom] = useState(null)
  const [rotation, setRotation] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [error, setError] = useState(false)
  const frame = useRef(null)
  const [bounds, setBounds] = useState({ width: 800, height: 600 })
  useEffect(() => {
    const element = frame.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0)
        setBounds({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const rotated = rotation % 180 !== 0
  const width = rotated ? size.height : size.width
  const height = rotated ? size.width : size.height
  const scale =
    zoom ??
    Math.min(
      1,
      Math.max(1, bounds.width - 64) / (width || 1),
      Math.max(1, bounds.height - 64) / (height || 1)
    )
  return (
    <div className="file-preview-pane">
      <div className="file-preview-controls">
        <button title="缩小" aria-label="缩小" onClick={() => setZoom(Math.max(0.1, scale - 0.25))}>
          <MagnifyingGlassMinus />
        </button>
        <span>{Math.round(scale * 100)}%</span>
        <button title="放大" aria-label="放大" onClick={() => setZoom(Math.min(8, scale + 0.25))}>
          <MagnifyingGlassPlus />
        </button>
        <i />
        <button onClick={() => setZoom(null)} aria-pressed={zoom === null}>
          <ArrowsOut />
          适应窗口
        </button>
        <button onClick={() => setZoom(1)}>原始尺寸</button>
        <button onClick={() => setRotation((current) => (current + 90) % 360)}>
          <ArrowClockwise />
          旋转
        </button>
        <small>{size.width > 0 ? `${size.width} × ${size.height}` : ''}</small>
      </div>
      <div ref={frame} className="file-image-stage">
        {error ? (
          <div className="file-preview-state" role="alert">
            <WarningCircle />
            <p>图片无法显示，请检查文件是否损坏或使用系统应用打开。</p>
          </div>
        ) : (
          <div
            className="file-image-scroll"
            style={{ minWidth: width * scale + 64, minHeight: height * scale + 64 }}
          >
            <div style={{ width: width * scale, height: height * scale, position: 'relative' }}>
              <img
                src={url}
                alt={title}
                draggable={false}
                onError={() => setError(true)}
                onLoad={(event) =>
                  setSize({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight
                  })
                }
                style={{
                  width: size.width ? size.width * scale : undefined,
                  height: size.height ? size.height * scale : undefined,
                  transform: `translate(-50%, -50%) rotate(${rotation}deg)`
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
function MediaPreview({ url, kind, active, title }) {
  const media = useRef(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!active) media.current?.pause()
  }, [active])
  useEffect(() => {
    const element = media.current
    return () => {
      element?.pause()
      element?.removeAttribute('src')
      element?.load()
    }
  }, [url])
  return (
    <div className={'file-media-stage ' + kind}>
      {error ? (
        <div className="file-preview-state" role="alert">
          <WarningCircle />
          <p>无法播放此文件</p>
          <small>文件编码不受支持或文件已损坏，可使用上方“系统应用打开”。</small>
        </div>
      ) : kind === 'video' ? (
        <video
          ref={media}
          src={url}
          controls
          preload="metadata"
          aria-label={title}
          onError={() => setError(true)}
        />
      ) : (
        <div className="file-audio-card">
          <DocumentIcon kind="audio" />
          <strong>{title}</strong>
          <audio
            ref={media}
            src={url}
            controls
            preload="metadata"
            aria-label={title}
            onError={() => setError(true)}
          />
        </div>
      )}
    </div>
  )
}
export default function FilePreviewWorkspace({ tab, active }) {
  const [resource, setResource] = useState(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const { showToast } = useToast()
  useEffect(() => {
    let disposed = false
    let blobUrl
    setResource(null)
    setError('')
    void (async () => {
      if (tab.blob) {
        if (tab.kind === 'doc')
          throw new Error('当前平台无法转换旧版 .doc，请在桌面版打开或先转换为 PDF / DOCX')
        blobUrl = URL.createObjectURL(tab.blob)
        return { url: blobUrl, kind: tab.kind }
      }
      if (tab.fileToken)
        return { url: convertFileSrc(tab.fileToken, 'nxdoc') + '?v=' + reload, kind: tab.kind }
      if (!tab.assetId || !backend.documents) throw new Error('文件访问记录不可用，请重新打开文件')
      const result = await backend.documents.preview(tab.assetId)
      if (!result.success || !result.url || !result.kind) throw new Error(result.message || '无法读取文件')
      return { url: result.url, kind: result.kind }
    })()
      .then((result) => {
        if (!disposed) setResource(result)
      })
      .catch((reason) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : '无法读取文件')
      })
    return () => {
      disposed = true
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [tab.fileToken, tab.assetId, tab.blob, tab.kind, tab.fileVersion, reload])
  const invokeFileAction = async (action) => {
    if (!tab.filePath) return
    try {
      if (action === 'open') await backend.openPath?.(tab.filePath)
      else await backend.showItemInFolder?.(tab.filePath)
    } catch (reason) {
      showToast('error', reason instanceof Error ? reason.message : '无法打开文件')
    }
  }
  const loading = (
    <div className="file-preview-state" role="status">
      <span className="file-preview-spinner" />
      <p>{tab.kind === 'doc' ? '正在转换 Word 文档…' : '正在加载文件…'}</p>
    </div>
  )
  return (
    <section
      className="file-preview-workspace"
      style={{ display: active ? 'flex' : 'none' }}
      aria-label={tab.title}
    >
      <header className="file-preview-header">
        <span className={'file-preview-type type-' + tab.kind}>
          <DocumentIcon kind={tab.kind} />
        </span>
        <div className="file-preview-title">
          <strong title={tab.title}>{tab.title}</strong>
          <small>
            {documentKindLabels[tab.kind || 'markdown']} · {sizeLabel(tab.fileSize)} · 只读预览
          </small>
        </div>
        <button onClick={() => setReload((value) => value + 1)} title="重新加载">
          <ArrowClockwise />
          <span>重新加载</span>
        </button>
        {tab.filePath && backend.showItemInFolder && (
          <button onClick={() => void invokeFileAction('reveal')} title="在文件夹中显示">
            <FolderOpen />
            <span>文件位置</span>
          </button>
        )}
        {tab.filePath && backend.openPath && (
          <button onClick={() => void invokeFileAction('open')} title="用系统默认应用打开">
            <ArrowSquareOut />
            <span>系统应用打开</span>
          </button>
        )}
      </header>
      {error ? (
        <div className="file-preview-state" role="alert">
          <WarningCircle />
          <p>暂时无法预览</p>
          <small>{error}</small>
          <button onClick={() => setReload((value) => value + 1)}>重新加载</button>
        </div>
      ) : !resource ? (
        loading
      ) : (
        <Suspense fallback={loading} key={reload + ':' + resource.url}>
          {resource.kind === 'image' && <ImagePreview url={resource.url} title={tab.title} />}
          {(resource.kind === 'video' || resource.kind === 'audio') && (
            <MediaPreview url={resource.url} title={tab.title} kind={resource.kind} active={active} />
          )}
          {resource.kind === 'pdf' && <PdfPreview docId={tab.id} url={resource.url} />}
          {resource.kind === 'docx' && <WordPreview url={resource.url} />}
        </Suspense>
      )}
    </section>
  )
}
