import { useState } from 'react'
import { backend } from '@/services/backend'
import { ToolError } from './ToolControls'

export default function TransferRecovery({ failure, decide, target }) {
  const [sql, setSql] = useState(failure.sql)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const create = failure.stage === 'create'

  async function applySql() {
    if (!sql.trim() || running || result) return
    setRunning(true)
    setError('')
    try {
      const response = await backend.queries.execute(Number(target.connectionId), target.databaseName, sql, undefined, 5000, target.schemaName)
      if (!response.success) throw Error(response.message || '执行失败')
      const details = ['执行成功']
      if (response.affectedRows != null) details.push(response.affectedRows + ' 行')
      if (response.durationMs != null) details.push(response.durationMs + ' ms')
      setResult(details.join(' · '))
    } catch (err) {
      setError(err.message || '执行失败')
    } finally {
      setRunning(false)
    }
  }

  return (
    <section className="nx-tool-panel nx-transfer-recovery">
      <strong>
        {create ? '目标表创建失败' : '写入失败'} · {failure.table}
      </strong>
      <ToolError>{failure.message}</ToolError>
      {!create && <small>请先核对目标表状态。重试将从当前表第一行开始。</small>}
      {failure.sql && (
        <>
          <label>
            <span>
              {create ? '建表语句' : '出错的 SQL'} · {target.label} / {target.databaseName}
            </span>
            <textarea
              className="nx-tool-sql"
              value={sql}
              spellCheck={false}
              disabled={running}
              onChange={(event) => {
                setSql(event.target.value)
                setResult('')
                setError('')
              }}
              onKeyDown={(event) => {
                if (!event.isComposing && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  applySql()
                }
              }}
            />
          </label>
          <ToolError>{error}</ToolError>
          {result && (
            <div className="nx-tool-success" role="status">
              {result}
            </div>
          )}
        </>
      )}
      <footer className="nx-tool-actions">
        <button
          type="button"
          className="nx-tool-secondary is-danger"
          disabled={running}
          onClick={() => decide('stop')}
        >
          停止传输
        </button>
        <button type="button" className="nx-tool-secondary" disabled={running} onClick={() => decide('skip')}>
          跳过此表
        </button>
        {!result && (
          <button
            type="button"
            className={failure.sql ? 'nx-tool-secondary' : 'nx-tool-primary'}
            disabled={running}
            onClick={() => decide('retry')}
          >
            {create ? '重试建表' : '重试失败数据'}
          </button>
        )}
        {failure.sql &&
          (result ? (
            <button type="button" className="nx-tool-primary" disabled={running} onClick={() => decide('resume')}>
              继续传输
            </button>
          ) : (
            <button type="button" className="nx-tool-primary" disabled={running || !sql.trim()} onClick={applySql}>
              {running ? '正在执行…' : '执行修改后的 SQL'}
            </button>
          ))}
      </footer>
    </section>
  )
}
