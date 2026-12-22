import { getPreference } from '../stores/usePreferences'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ExportFileResult from './ExportFileResult'
import { Check, DownloadSimple, FileCsv, FileJs, X } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useDialogFocus } from '../hooks/useDialogRequest'

function csvValue(value) {
  const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
  return /[",;\t\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}

function toCsv(columns, rows) {
  const separator = getPreference('delimiter')
  const lines = rows.map((row) => columns.map((key) => csvValue(row[key])).join(separator))
  if (getPreference('csvHeader')) lines.unshift(columns.map(csvValue).join(separator))
  return (getPreference('csvEncoding') === 'bom' ? '\uFEFF' : '') + lines.join('\r\n')
}

export default function TableDataExportDialog({ tableName, columns, rows, page, filtered, hasPending, onClose }) {
  const [format, setFormat] = useState(() => getPreference('exportFormat'))
  const [name, setName] = useState(tableName.replace(/[\\/]/g, '_') + '_data')
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const input = useRef(null)
  const done = useRef(null)
  const base = name.trim().replace(/\.(csv|json)$/i, '')
  const fileName = base + '.' + format
  const close = () => {
    if (!exporting) onClose()
  }
  useDialogFocus(input, close)
  useEffect(() => {
    if (result) done.current?.focus()
    else if (error) input.current?.focus()
  }, [result, error])

  async function submit(event) {
    event.preventDefault()
    if (exporting || !base || result) return
    if (/[\\/]/.test(base)) return setError('文件名不能包含路径分隔符')
    setExporting(true)
    setError('')
    try {
      const response = await backend.saveTextFile({
        defaultFileName: fileName,
        content: format === 'csv' ? toCsv(columns, rows) : JSON.stringify(rows, null, 2),
        kind: format
      })
      if (response.success) setResult(response)
      else if (!response.canceled) setError(response.message || '导出失败')
    } catch (err) {
      setError(err.message || '导出失败')
    } finally {
      setExporting(false)
    }
  }

  return createPortal(
    <div
      className="confirm-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <section className="nx-grid-export" role="dialog" aria-modal="true" aria-labelledby="grid-export-title">
        <header>
          <DownloadSimple weight="duotone" />
          <h2 id="grid-export-title">导出当前页</h2>
          <button
            className="confirm-dialog-close"
            type="button"
            onClick={close}
            disabled={exporting}
            aria-label="关闭"
          >
            <X />
          </button>
        </header>
        {result ? (
          <>
            <ExportFileResult filePath={result.filePath} message={result.message} compact />
            <footer>
              <button type="button" className="primary" ref={done} onClick={close}>
                完成
              </button>
            </footer>
          </>
        ) : (
          <form onSubmit={submit}>
            <div className="nx-grid-export-body">
              <div className="nx-grid-export-summary">
                <strong title={tableName}>{tableName}</strong>
                <span>
                  {filtered ? '筛选结果' : '当前数据'} ·{' '}
                  {`第 ${page} 页 · ${rows.length} 行 · ${columns.length} 列`}
                </span>
              </div>
              {hasPending && <small>仅导出已保存的数据，不包含未提交的修改。</small>}
              <fieldset disabled={exporting}>
                <legend>文件格式</legend>
                {['csv', 'json'].map((value) => {
                  const Icon = value === 'csv' ? FileCsv : FileJs
                  return (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={format === value}
                      onClick={() => setFormat(value)}
                    >
                      <Icon weight="duotone" />
                      {value.toUpperCase()}
                      {format === value && <Check weight="bold" />}
                    </button>
                  )
                })}
              </fieldset>
              <label>
                文件名
                <span className="nx-grid-export-name">
                  <input
                    ref={input}
                    value={name}
                    disabled={exporting}
                    onChange={(event) => {
                      setName(event.target.value)
                      setError('')
                    }}
                  />
                  <span>.{format}</span>
                </span>
              </label>
              {error && <div role="alert">{error}</div>}
            </div>
            <footer>
              <button type="button" onClick={close} disabled={exporting}>
                取消
              </button>
              <button type="submit" className="primary" disabled={exporting || !base}>
                <DownloadSimple />
                {exporting ? '正在导出…' : '导出'}
              </button>
            </footer>
          </form>
        )}
      </section>
    </div>,
    document.body
  )
}
