import { lazy, Suspense, useState } from 'react'
import { Code, Play } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { DatabaseFields, ToolError, useToolDatabase } from './ToolControls'

const SqlEditor = lazy(() => import('../SqlEditor'))

export default function RoutineEditorView(tools) {
  const [sql, setSql] = useState(tools.initialRoutineSql ?? '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const db = useToolDatabase(tools, { initial: tools.initialSource, onChange: () => setResult(null) })

  async function execute(statement) {
    if (!statement.trim() || busy) return
    if (!db.ready) return setResult({ success: false, message: '请选择数据库' })
    setBusy(true)
    setResult(null)
    try {
      setResult(await backend.queries.execute(Number(db.connectionId), db.databaseName, statement, undefined, 5000, db.schemaName))
    } catch (err) {
      setResult({ success: false, message: err.message || '执行失败' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="nx-tool-page">
      <section className="nx-tool-panel nx-tool-toolbar">
        <DatabaseFields db={db} disabled={busy} />
        <button
          type="button"
          className="nx-tool-primary"
          disabled={busy || !sql.trim() || !db.ready}
          onClick={() => execute(sql)}
        >
          <Play weight="fill" />
          {busy ? '正在执行…' : '运行全部 SQL'}
        </button>
      </section>
      <section className="nx-tool-panel nx-routine">
        <header>
          <strong>
            <Code />
            存储过程 SQL
          </strong>
          <span>
            Ln {cursor.line}, Col {cursor.column}
          </span>
        </header>
        <div className="nx-routine-editor" inert={busy}>
          <Suspense fallback={<span>正在加载…</span>}>
            <SqlEditor
              value={sql}
              dialect={db.engine}
              onChange={(value) => {
                setSql(value)
                setResult(null)
              }}
              onCursorChange={setCursor}
              onRunQuery={execute}
              placeholder={'CREATE PROCEDURE procedure_name(...)\nBEGIN\n  -- SQL\nEND;'}
            />
          </Suspense>
        </div>
        <footer>
          {result ? (
            result.success ? (
              <div role="status" className="nx-tool-success">
                {result.message || '执行成功'}
                {result.durationMs != null && ' · ' + result.durationMs + ' ms'}
              </div>
            ) : (
              <ToolError>{result.message || '执行失败'}</ToolError>
            )
          ) : (
            <small>
              {busy ? '正在执行…' : '在所选数据库执行 SQL。运行完整过程定义时，请使用“运行全部 SQL”。'}
            </small>
          )}
        </footer>
      </section>
    </div>
  )
}
