import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { backend, isMock } from '@/services/backend'
import { CheckCircle, FolderOpen, X } from '@phosphor-icons/react'

export default function ExportFileResult({ filePath, message, compact = false, onClose }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const local = !isMock && filePath
  async function open(reveal) {
    setOpening(true)
    setError('')
    try {
      if (reveal) await backend.showItemInFolder(filePath)
      else await backend.openPath(filePath)
    } catch (e) {
      setError(e.message || '无法打开，请检查文件是否仍在原位置')
    } finally {
      setOpening(false)
    }
  }
  return (
    <div className={`file-export-result${compact ? ' compact' : ''}`}>
      <div className="file-export-result-message" role="status">
        <CheckCircle weight="fill" />
        <strong>导出完成</strong>
        {onClose && (
          <button type="button" className="confirm-dialog-close" aria-label="关闭" onClick={onClose}>
            <X />
          </button>
        )}
      </div>
      {local ? (
        <>
          {message && message !== '导出完成' && <span>{message}</span>}
          <button
            type="button"
            className="file-export-result-path"
            disabled={opening}
            title="点击在文件夹中显示该文件"
            onClick={() => open(true)}
          >
            <FolderOpen />
            <span>保存路径</span>
            <code>{filePath}</code>
          </button>
        </>
      ) : (
        <span>{isMock ? '已请求下载，请在浏览器下载列表中查看。' : message || '未返回保存路径'}</span>
      )}
      {error && <span role="alert">{error}</span>}
      {(local || onClose) && (
        <div className="file-export-actions">
          {local && (
            <>
              <button type="button" disabled={opening} onClick={() => open(false)}>
                打开文件
              </button>
              <button type="button" disabled={opening} onClick={() => open(true)}>
                打开所在文件夹
              </button>
            </>
          )}
          {onClose && (
            <button type="button" className="primary" onClick={onClose}>
              完成
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function ExportCompleteDialog({ result, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="nx-export-complete"
      aria-label="导出完成"
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <ExportFileResult filePath={result.filePath} message={result.message} onClose={onClose} />
    </dialog>,
    document.body
  )
}

export function useExportDialog(active) {
  const [result, setResult] = useState(null)
  function showExportResult(response) {
    if (response?.success && !response.canceled) setResult(response)
  }
  const exportDialog = active && result && (
    <ExportCompleteDialog result={result} onClose={() => setResult(null)} />
  )
  return { showExportResult, exportDialog }
}
