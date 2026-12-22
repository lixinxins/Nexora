import { backend } from '@/services/backend'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DownloadSimple, FolderOpen, X } from '@phosphor-icons/react'
const formatBytes = (bytes) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}
export default function SshDownloadDialog({ download, progress, canceling, transferError, onCancel, onClose }) {
  const dialogRef = useRef(null)
  const titleId = useId()
  const [openError, setOpenError] = useState(null)
  const [opening, setOpening] = useState(false)
  const pending = !download.result
  const success = download.result?.success
  const localPath = success ? download.result?.localPath : undefined
  const scanning = progress?.phase === 'scanning'
  const percent = success
    ? 100
    : progress && !scanning
      ? progress.totalBytes > 0
        ? Math.min(100, Math.round((progress.transferredBytes / progress.totalBytes) * 100))
        : 0
      : 0
  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  const openDownloaded = async (reveal = false) => {
    if (!localPath || opening) return
    setOpening(true)
    setOpenError(null)
    try {
      const open = reveal ? backend.showItemInFolder : backend.openPath
      if (!open) throw new Error('当前环境不支持打开本地文件')
      await open(localPath)
    } catch (error) {
      setOpenError(`打开失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setOpening(false)
    }
  }
  return createPortal(
    <dialog
      ref={dialogRef}
      className="ssh-download-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header>
        <DownloadSimple size={20} />
        <h2 id={titleId}>{download.directory ? '下载文件夹' : '下载文件'}</h2>
        <button
          type="button"
          className="ssh-download-close"
          title="关闭下载窗口"
          aria-label="关闭下载窗口"
          disabled={pending}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="ssh-download-body">
        <strong className="ssh-download-name" title={download.name}>
          {download.name}
        </strong>
        <p
          className={`ssh-download-status${download.result && !success && !download.result.canceled ? ' error' : ''}`}
          role="status"
        >
          {download.result?.message ??
            (canceling
              ? '正在取消下载…'
              : !progress
                ? '正在准备下载…'
                : scanning
                  ? '正在扫描文件…'
                  : percent === 100
                    ? '正在保存下载结果…'
                    : '正在下载…')}
        </p>
        {(pending || success) && (
          <>
            <progress
              max={100}
              value={pending && (!progress || scanning) ? undefined : percent}
              aria-label="下载进度"
            />
            <div className="ssh-download-progress-detail">
              <span>
                {progress && !scanning
                  ? `${formatBytes(progress.transferredBytes)} / ${formatBytes(progress.totalBytes)}`
                  : scanning
                    ? `已发现 ${progress?.fileCount ?? 0} 个文件`
                    : ''}
              </span>
              <strong>{!scanning && (progress || success) ? `${percent}%` : ''}</strong>
            </div>
            {progress && download.directory && (
              <p className="ssh-download-current" title={progress.fileName}>
                {progress.phase === 'downloading'
                  ? `${progress.fileIndex ?? 0} / ${progress.fileCount ?? 0} 个文件 · `
                  : ''}
                {progress.fileName}
              </p>
            )}
          </>
        )}
        {localPath && (
          <div className="ssh-download-result">
            <span>保存位置</span>
            <button
              type="button"
              className="ssh-download-path"
              title={download.directory ? '打开下载的文件夹' : '使用系统默认应用打开文件'}
              disabled={opening}
              onClick={() => void openDownloaded()}
            >
              {localPath}
            </button>
          </div>
        )}
        {(transferError || openError) && (
          <p className="ssh-download-error" role="alert">
            {openError ?? transferError}
          </p>
        )}
      </div>
      <footer>
        {localPath && (
          <button type="button" disabled={opening} onClick={() => void openDownloaded(true)}>
            <FolderOpen size={16} />
            打开所在文件夹
          </button>
        )}
        {pending ? (
          <button type="button" disabled={!progress || canceling} onClick={onCancel}>
            {canceling ? '取消中…' : '取消下载'}
          </button>
        ) : (
          <button type="button" onClick={onClose}>
            关闭
          </button>
        )}
      </footer>
    </dialog>,
    document.body
  )
}
