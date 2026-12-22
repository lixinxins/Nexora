import { backend } from '@/services/backend'
import { useEffect, useMemo, useState } from 'react'
import { DownloadSimple, FileCode, FileSql, FolderOpen, Table, WarningCircle, X } from '@phosphor-icons/react'
import ExportFileResult from './ExportFileResult'
export default function ExportSqlPreviewModal({
  connection,
  database,
  table,
  initialIncludeData = false,
  onClose,
  onConfirmExport
}) {
  const [includeData, setIncludeData] = useState(initialIncludeData)
  const [maxRowsPerTable, setMaxRowsPerTable] = useState(50)
  const [loading, setLoading] = useState(true)
  const [previewRes, setPreviewRes] = useState(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState(null)
  const [exportResult, setExportResult] = useState(null)
  const [exportError, setExportError] = useState('')
  const exportPercent = useMemo(() => {
    if (!exportProgress || exportProgress.total <= 0) return 0
    return Math.min(100, Math.round((exportProgress.current / exportProgress.total) * 100))
  }, [exportProgress])
  useEffect(() => {
    let active = true
    setLoading(true)
    setErrorMsg('')
    const loadPreview = async () => {
      try {
        const res = await backend.databases.previewExportSql(
          connection.id,
          database.name,
          table?.name,
          includeData,
          maxRowsPerTable,
          table?.schemaName
        )
        if (!active) return
        if (res.success) {
          setPreviewRes(res)
        } else {
          setErrorMsg(res.message || '生成 SQL 预览失败')
        }
      } catch (err) {
        if (active) setErrorMsg(err instanceof Error ? err.message : '加载 SQL 预览异常')
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadPreview()
    return () => {
      active = false
    }
  }, [connection.id, database.name, table?.name, includeData, maxRowsPerTable])
  useEffect(
    () =>
      backend.databases.onExportSqlProgress?.((progress) => {
        setExportProgress(progress)
      }),
    []
  )
  const confirmExport = async () => {
    if (exporting) return
    setExporting(true)
    setExportProgress(null)
    setExportResult(null)
    setExportError('')
    try {
      const result = await onConfirmExport(includeData)
      if (result.canceled) return
      if (result.success) setExportResult(result)
      else setExportError(result.message || '导出失败，请检查数据库连接及磁盘写入权限')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : '导出发生错误')
    } finally {
      setExporting(false)
    }
  }
  const closeIfIdle = () => {
    if (!exporting) onClose()
  }
  return (
    <div className="confirm-dialog-backdrop" role="presentation" onMouseDown={closeIfIdle}>
      <section
        className="import-preview-dialog sql-export-preview-dialog"
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="import-preview-header">
          <div className="import-preview-title">
            <DownloadSimple className="preview-title-icon" />
            <div>
              <h2>导出 SQL 脚本 - 结构与数据预览</h2>
              <p>
                目标位置：<strong>{connection.name}</strong> &bull;{' '}
                <strong>
                  {database.name}
                  {table ? `.${table.name}` : ''}
                </strong>
              </p>
            </div>
          </div>
          <button type="button" className="confirm-dialog-close" onClick={closeIfIdle} disabled={exporting}>
            <X />
          </button>
        </header>

        <div className="import-meta-bar">
          <div className="format-picker">
            <span className="picker-label">导出模式：</span>
            <button
              type="button"
              className={`format-btn ${!includeData ? 'active' : ''}`}
              disabled={exporting}
              onClick={() => setIncludeData(false)}
            >
              <FileCode /> 仅导出表结构 (DDL)
            </button>
            <button
              type="button"
              className={`format-btn ${includeData ? 'active' : ''}`}
              disabled={exporting}
              onClick={() => setIncludeData(true)}
            >
              <FileSql /> 导出结构和数据 (DDL + INSERT)
            </button>
          </div>

          {includeData && (
            <div className="format-picker" style={{ marginLeft: '12px' }}>
              <span className="picker-label">每表数据预览：</span>
              <button
                type="button"
                className={`format-btn ${maxRowsPerTable === 50 ? 'active' : ''}`}
                disabled={exporting}
                onClick={() => setMaxRowsPerTable(50)}
              >
                50 行
              </button>
              <button
                type="button"
                className={`format-btn ${maxRowsPerTable === 100 ? 'active' : ''}`}
                disabled={exporting}
                onClick={() => setMaxRowsPerTable(100)}
              >
                100 行
              </button>
              <button
                type="button"
                className={`format-btn ${maxRowsPerTable === 200 ? 'active' : ''}`}
                disabled={exporting}
                onClick={() => setMaxRowsPerTable(200)}
              >
                200 行
              </button>
            </div>
          )}

          <div className="meta-badge highlight" style={{ marginLeft: 'auto' }}>
            <Table />{' '}
            <span>
              {table
                ? `表: ${table.name}`
                : `全库共 ${previewRes?.tableCount ?? database.tables?.length ?? 0} 张表`}
            </span>
          </div>
        </div>

        <div className="import-preview-body sql-code-preview-body">
          {loading ? (
            <div className="database-tables-empty">
              <strong>正在渲染 SQL 导出预览…</strong>
            </div>
          ) : (
            <div className="sql-code-editor-wrap">
              <pre className="sql-code-preview-content">
                <code>{previewRes?.sqlPreview || '-- 无导出的 SQL 内容'}</code>
              </pre>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="import-feedback-alert error">
            <WarningCircle /> <span>{errorMsg}</span>
          </div>
        )}

        {exporting && (
          <div className="sql-export-progress" role="status" aria-live="polite">
            <div>
              <strong>{exportProgress?.message || '正在准备导出...'}</strong>
              <span>{exportPercent}%</span>
            </div>
            <div className="sql-export-progress-track" aria-label={`导出进度 ${exportPercent}%`}>
              <span style={{ width: `${Math.max(exportPercent, 4)}%` }} />
            </div>
          </div>
        )}

        {exportError && (
          <div className="import-feedback-alert error">
            <WarningCircle /> <span>{exportError}</span>
          </div>
        )}

        {exportResult?.success && exportResult.filePath && (
          <ExportFileResult filePath={exportResult.filePath} message={exportResult.message} />
        )}

        <footer className="import-preview-footer">
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
            {exportResult?.success
              ? '文件已保存，点击上方路径可打开所在文件夹'
              : '确认后将弹窗选择保存路径并开始生成 .sql 脚本文件'}
          </div>

          <div className="footer-action-btns">
            <button type="button" className="confirm-dialog-cancel" onClick={closeIfIdle} disabled={exporting}>
              {exportResult?.success ? '关闭' : '取消'}
            </button>
            <button
              type="button"
              className="confirm-dialog-primary"
              disabled={loading || exporting}
              onClick={() => void confirmExport()}
            >
              <FolderOpen />{' '}
              {exporting ? '正在导出…' : exportResult?.success ? '重新选择位置并导出' : '确认选择保存位置并导出'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}
