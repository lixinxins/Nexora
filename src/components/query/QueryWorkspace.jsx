import { useExportDialog } from '../ExportFileResult'
import { useQuerySave } from './QuerySaveProvider'
import { useCommands } from '../layout/commands'
import { useSaveShortcut } from '../../hooks/useSaveShortcut'
import { saveDraft, scheduleDraft, removeDraft } from '../../preferences/query-drafts'
import { useToast } from '../../contexts/ToastContext'
import { registerQueryEditor } from '../../utils/query-insertion'
import { backend, isMock } from '@/services/backend'
/**
 * QueryWorkspace 主壳组件
 * 编排所有子组件和工具栏 JSX，管理全局状态并协调各 hooks 之间的数据流。
 * 从原始 1157 行单体文件拆分而来，当前仅负责状态编排和组件组合。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowsInLineHorizontal,
  Clock,
  FloppyDisk,
  MagnifyingGlass,
  Play,
  ShieldWarning,
  Square,
  TextAlignLeft,
  Warning
} from '@phosphor-icons/react'
import { changesDatabaseStructure } from '@/shared/sql-context'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { usePreference, setPreference, shortcutLabel } from '../../stores/usePreferences'
import { useConfirmDialog } from '../ConfirmDialog'
import SearchableSelect from '../SearchableSelect'
import SqlEditor from '../SqlEditor'
import { usePanelResize } from './hooks/usePanelResize'
import { useDialogRequest } from '../../hooks/useDialogRequest'
import { PRESET_SNIPPETS } from './utils/snippets'
import QueryDialog from './QueryDialog'
import QueryHistoryDialog from './QueryHistoryDialog'
import { statusText, useQueryExecution } from './hooks/useQueryExecution'

import { useDatabaseOptions } from './hooks/useDatabaseOptions'
import { useCompletionCandidates } from './hooks/useCompletionCandidates'
import { useSqlFormatter } from './hooks/useSqlFormatter'
import ResultPanel from './ResultPanel'
import ProcessListWorkspace from '../ProcessListWorkspace'
/**
 * QueryWorkspace 主组件
 * 将各 hook 返回的状态注入到工具栏 JSX 和子组件中，自身不包含业务逻辑。
 */
function QueryWorkspace({ tabId, active, connections, context, onDatabaseChange, onSqlChange }) {
  if (context.isProcessList && context.connectionId) {
    const conn = connections.find((c) => c.id === context.connectionId)
    return (
      <ProcessListWorkspace
        connectionId={context.connectionId}
        connectionName={context.connectionName || conn?.name || '数据库连接'}
        engine={conn?.engine}
        active={active}
      />
    )
  }
  const isMac = navigator.userAgent.includes('Macintosh')
  const modKey = isMac ? '⌘' : 'Ctrl'
  const updateQueryText = useQueryTabsStore((s) => s.updateQueryText)
  const saveQuery = useQuerySave()
  const saveKey = usePreference('keySave')
  const { confirm, confirmDialog } = useConfirmDialog()
  const editorRef = useRef(null)

  const selectedConnectionId = context.connectionId ? String(context.connectionId) : ''
  const selectedDatabaseName = context.databaseName ?? ''
  const [databasesBusy, setDatabasesBusy] = useState(false)
  const highRiskGuardEnabled = usePreference('riskGuard')
  const runKey = usePreference('keyRun')
  const connectionId = selectedConnectionId ? Number(selectedConnectionId) : null
  const databaseName = selectedDatabaseName
  useEffect(() => {
    if (active) return registerQueryEditor(connectionId, databaseName, editorRef)
  }, [active, connectionId, databaseName])
  const selectedConnection = connections.find((c) => c.id === connectionId)
  const queryDriver = !!selectedConnection?.queryDriver
  const interruptible = !queryDriver || selectedConnection?.engine === "DuckDB"
  const nativeCommand = queryDriver && ['MongoDB', 'Redis'].includes(selectedConnection.engine)
  const selectedDatabase = selectedConnection?.databases.find((db) => db.name === databaseName)
  const isProduction = selectedConnection?.environment === 'production'
  const toggleHighRiskGuard = (checked) => setPreference('riskGuard', checked)
  // 连接选项：所有非 SSH 连接
  const connectionOptions = useMemo(
    () =>
      connections
        .filter((c) => c.engine !== 'SSH' && c.engine !== 'RDP')
        .map((c) => ({ value: String(c.id), label: c.name })),
    [connections]
  )
  // 选择连接后自动打开以加载数据库列表
  useEffect(() => {
    if (!selectedConnection || selectedConnection.open) return
    setDatabasesBusy(true)
    ;(async () => {
      try {
        const result = await backend.connections.open(selectedConnection.id)
        if (result.success) {
          await useConnectionStore.getState().actions.refreshConnection(selectedConnection.id)
        }
      } catch {
        /* ignore */
      } finally {
        setDatabasesBusy(false)
      }
    })()
  }, [selectedConnection?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // 从选中连接派生数据库下拉选项
  const databaseOptions = useDatabaseOptions(selectedConnection)
  const [sql, setSql] = useState(context.initialSql ?? '')
  const { showToast } = useToast()
  const autoDraft = usePreference('sqlDraft')
  const draftId = context.draftId || tabId
  const updateDraft = () => {
    try {
      saveDraft(draftId, sql, context)
      return true
    } catch {
      showToast('error', 'SQL 草稿保存失败，请检查本地存储空间')
      return false
    }
  }
  useLayoutEffect(() => {
    if (tabId) updateQueryText(tabId, sql)
  }, [tabId, sql, updateQueryText])
  const lastDraftSql = useRef(context.initialSql ?? '')
  useEffect(() => {
    if (!tabId) return
    if (context.savedQueryId && sql === context.initialSql) {
      lastDraftSql.current = sql
      removeDraft(draftId)
      return
    }
    if (!autoDraft || sql === lastDraftSql.current) return
    return scheduleDraft(draftId, () => {
      if (updateDraft()) lastDraftSql.current = sql
    })
  }, [autoDraft, sql, tabId, context, draftId])
  useSaveShortcut(active, () => saveQuery(tabId))
  const [selectedSql, setSelectedSql] = useState('')
  const onSqlChangeRef = useRef(onSqlChange)
  onSqlChangeRef.current = onSqlChange
  useEffect(() => {
    onSqlChangeRef.current?.(sql)
  }, [sql]) // P3: 同步 SQL 到父组件缓存
  const [formatError, setFormatError] = useState('')
  // 面板高度拖拽调整（编辑器 vs 结果面板）
  const workspaceRef = useRef(null)
  const shellRef = useRef(null)
  const { editorHeightPercent, handleResizeMouseDown } = usePanelResize(workspaceRef, shellRef)
  const [cursorPosition, setCursorPosition] = useState({ line: 1, column: 1 })
  const { request, ask, finish } = useDialogRequest(null)
  const handleExecuted = async (executedConnectionId, executedSql, result) => {
    if (executedConnectionId !== connectionId) return
    if (result.currentDatabase !== undefined && result.currentDatabase !== databaseName) {
      onDatabaseChange(executedConnectionId, result.currentDatabase)
    }
    if (
      result.refresh ||
      (!result.transaction &&
        (changesDatabaseStructure(executedSql) ||
          result.statementResults?.some((s) => s.success && (s.write || ['COMMIT', 'END'].includes(s.kind)))))
    ) {
      await useConnectionStore
        .getState()
        .actions.refreshConnection(executedConnectionId)
        .catch(() => showToast('error', '执行完成，刷新连接信息失败'))
      // 结构变更后刷新当前库的表列表，其他库保留已加载内容
      await useConnectionStore
        .getState()
        .actions.refreshDatabase(executedConnectionId, result.currentDatabase || databaseName)
        .catch(() => {})
    }
  }
  const q = useQueryExecution({
    tabId,
    connectionId,
    databaseName,
    engine: selectedConnection?.engine,
    sql,
    editorRef,
    confirm,
    ask,
    isProduction,
    guard: highRiskGuardEnabled,
    autoRun: context.autoRun,
    onExecuted: handleExecuted,
    active
  })
  const { result, job, tx, busy, run, panel } = q
  const running = !!job || !!q.loading
  const fileInput = useRef(null)
  const openFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = (await file.text()).replace(/\r\n?/g, '\n')
      useQueryTabsStore.getState().openQueryWithSql(connectionId, databaseName, text, connections)
    } catch (err) {
      showToast('error', err.message)
    }
  }
  const openHistory = async () => {
    try {
      const h = await ask({ type: 'history', connectionId })
      if (h) useQueryTabsStore.getState().openQueryWithSql(connectionId, h.databaseName, h.sql, connections)
    } catch (err) {
      showToast('error', err.message)
    }
  }
  const completionCandidates = useCompletionCandidates(selectedDatabase)
  const { formatSql, compressSql } = useSqlFormatter(
    sql,
    setSql,
    selectedConnection?.engine,
    editorRef,
    setFormatError
  )
  const runnableSelection = selectedSql.trim()
  const contextLabel = [selectedConnection?.name, databaseName].filter(Boolean).join(' / ')
  const execute = (options) => run({ ...options, context: contextLabel })
  const { showExportResult, exportDialog } = useExportDialog(active)
  async function exportSqlFile() {
    try {
      const result = await backend.saveTextFile({ defaultFileName: (context.title || 'query') + '.sql', content: sql })
      if (!result.success && !result.canceled) throw Error(result.message)
      showExportResult(result)
    } catch (err) {
      showToast('error', err.message || '导出失败')
    }
  }
  useCommands(active, {
    run: () => !busy && !q.pending && sql.trim() && execute(),
    all: () => !busy && !q.pending && sql.trim() && execute({ scope: 'all' }),
    stop: () => (interruptible || job?.multiple || q.loading) && (job?.id || q.loading) && q.cancel(),
    save: () => saveQuery(tabId),
    saveAs: exportSqlFile,
    format: () => !busy && !nativeCommand && formatSql(),
    compress: () => !busy && !nativeCommand && compressSql(),
    find: () => editorRef.current?.openSearch(),
    plan: () => !queryDriver && !busy && !q.pending && sql.trim() && execute({ plan: true }),
    history: openHistory
  })
  return (
    <section
      className={`query-workspace${active ? ' active' : ''}${isProduction ? ' is-production' : ''}`}
      ref={workspaceRef}
    >
      {exportDialog}
      {/* 生产环境防呆强视觉警示条 */}
      {isProduction && (
        <div className="query-production-banner" role="alert">
          <div className="query-production-banner-copy">
            <Warning size={15} weight="fill" />
            <strong>生产环境 (PRODUCTION)</strong>
            <span>
              当前连接为「{selectedConnection?.name}」{databaseName ? ` · 数据库 ${databaseName}` : ''}，执行
              UPDATE / DELETE / DDL 前请务必核对 WHERE 条件
            </span>
          </div>
          <label
            className="query-high-risk-toggle"
            title="执行无 WHERE 的 UPDATE/DELETE 或 DROP/TRUNCATE 前弹窗确认"
          >
            <input
              type="checkbox"
              checked={highRiskGuardEnabled}
              onChange={(e) => toggleHighRiskGuard(e.target.checked)}
            />
            <ShieldWarning size={13} />
            <span>高危 SQL 拦截</span>
          </label>
        </div>
      )}
      <div className="query-toolbar">
        {/* 运行 / 停止按钮 */}
        {running ? (
          <button
            type="button"
            className="run-query stop-query"
            onClick={q.cancel}
            disabled={!q.loading && ((!interruptible && !job?.multiple) || !job?.id)}
            title={!interruptible && !q.loading ? (job?.multiple ? '等待当前语句结束，跳过后续语句' : '当前驱动不支持中断单条语句') : '停止当前查询'}
          >
            <Square weight="fill" />
            {!interruptible && job?.multiple && !q.loading ? '停止后续' : '停止'}
          </button>
        ) : (
          <button
            type="button"
            className="run-query"
            onClick={() => void execute()}
            disabled={!sql.trim() || q.pending || busy}
            title={
              runnableSelection
                ? `仅运行选中的 SQL（${shortcutLabel(runKey)}）`
                : `运行光标所在 SQL（${shortcutLabel(runKey)}）`
            }
          >
            <Play weight="fill" />
            {runnableSelection ? '运行选中' : '运行当前'}
          </button>
        )}
        <button
          type="button"
          className="format-query"
          disabled={busy || q.pending || !sql.trim()}
          onClick={() => void execute({ scope: 'all' })}
          title={`运行整个 SQL 脚本（${modKey} + Shift + Enter）`}
        >
          <Play />
          运行全部
        </button>
        <select
          className="nq-policy"
          aria-label="批量执行策略"
          disabled={busy || nativeCommand}
          value={q.policy}
          onChange={(e) => q.setPolicy(e.target.value)}
        >
          <option value="stop">遇错停止</option>
          <option value="continue">遇错继续</option>
          <option disabled={queryDriver} value="atomic">事务批次</option>
        </select>
        <select
          className="nq-policy"
          value=""
          aria-label="更多执行范围"
          disabled={busy || q.pending || !sql.trim()}
          onChange={(e) => {
            if (e.target.value === 'profile') void execute({ plan: 'profile' })
            else if (e.target.value) void execute({ scope: e.target.value })
          }}
        >
          <option value="">执行范围</option>
          <option value="after">从当前语句开始</option>
          <option value="before">执行至当前语句</option>
          <option disabled={queryDriver} value="profile">实测当前 SELECT</option>
        </select>
        <button
          className="format-query"
          type="button"
          title="预估执行计划（不执行写入）"
          disabled={queryDriver || busy || q.pending || !sql.trim()}
          onClick={() => execute({ plan: true })}
        >
          <TextAlignLeft />
          执行计划
        </button>
        <button
          type="button"
          className="format-query nx-save-query"
          disabled={!sql.trim()}
          title={'保存查询（' + shortcutLabel(saveKey) + '）'}
          aria-label="保存查询"
          onClick={() => saveQuery(tabId)}
        >
          <FloppyDisk />
          保存
        </button>
        {/* 搜索 */}
        <button
          type="button"
          className="format-query"
          onClick={() => editorRef.current?.openSearch()}
          title={`在 SQL 中搜索（${modKey} + F）`}
        >
          <MagnifyingGlass />
          搜索
        </button>
        {/* 格式化 & 压缩 */}
        <button
          type="button"
          className="format-query"
          onClick={formatSql}
          disabled={nativeCommand || !sql.trim()}
          title="格式化 SQL（Shift + Alt + F）"
        >
          <TextAlignLeft />
          格式化
        </button>
        <button
          type="button"
          className="compress-query"
          onClick={compressSql}
          disabled={nativeCommand || !sql.trim()}
          title="压缩 SQL（Shift + Alt + M）"
        >
          <ArrowsInLineHorizontal />
          压缩
        </button>
        {formatError && (
          <span className="query-format-error" title={formatError}>
            {formatError}
          </span>
        )}
        <button
          type="button"
          className="format-query"
          title="当前连接执行历史"
          disabled={!connectionId}
          onClick={openHistory}
        >
          <Clock />
          历史
        </button>
        <input hidden ref={fileInput} type="file" accept=".sql,.txt" onChange={openFile} />
        <select
          className="nq-policy"
          aria-label="文件与模板"
          value=""
          onChange={(e) => {
            const value = e.target.value
            if (value === 'open') fileInput.current?.click()
            else if (value === 'save')
              void exportSqlFile()
            else if (value) editorRef.current?.insertSql(PRESET_SNIPPETS[Number(value)].sql)
          }}
        >
          <option value="">文件与模板</option>
          <option value="open">打开 SQL 文件</option>
          <option value="save" disabled={!sql.trim()}>
            导出 SQL 文件
          </option>
          <optgroup disabled={nativeCommand} label="插入模板">
            {PRESET_SNIPPETS.map((s, i) => (
              <option key={s.name} value={i}>
                {s.name}
              </option>
            ))}
          </optgroup>
        </select>
        <span className="nq-spacer" />
        {isMock && (
          <span className="nq-mock" title="所有连接使用本地 SQLite 快照模拟，未接入数据库服务器">
            SQLite 模拟
          </span>
        )}
      </div>
      <div className="nq-context">
        <span className="query-database-label">连接</span>
        <div className="query-database-select query-connection-select">
          <SearchableSelect
            value={selectedConnectionId}
            options={connectionOptions}
            placeholder="选择连接"
            disabled={q.locked}
            onChange={(value) => {
              onDatabaseChange(value ? Number(value) : null, '')
            }}
          />
        </div>
        {selectedConnectionId && (
          <>
            <span className="query-database-label">数据库</span>
            <div className="query-database-select query-db-select">
              <SearchableSelect
                value={selectedDatabaseName}
                options={[{ value: '', label: '不指定数据库' }, ...databaseOptions]}
                placeholder={databasesBusy ? '加载数据库中…' : '选择数据库（可选）'}
                disabled={databasesBusy || q.locked}
                onChange={(value) => {
                  onDatabaseChange(connectionId, value)
                }}
              />
            </div>
          </>
        )}
        <label className="nq-toggle">
          <input
            type="checkbox"
            checked={q.readOnly}
            disabled={q.locked}
            onChange={async (e) => {
              const checked = e.target.checked
              if (
                !checked &&
                isProduction &&
                !(await confirm({ title: '允许生产环境写入？', message: contextLabel, confirmLabel: '允许写入' }))
              )
                return
              q.setReadOnly(checked)
            }}
          />
          只读
        </label>
        <select
          className="nq-policy"
          aria-label="事务模式"
          value={tx ? 'manual' : 'auto'}
          disabled={queryDriver || busy || !connectionId || q.pending || !!tx}
          onChange={() => void q.control('begin')}
        >
          <option value="auto">自动提交</option>
          <option value="manual">手动事务</option>
        </select>
        {tx && (
          <div className="nx-q nq-transaction">
            <strong title={tx.savepoints.join(' / ')}>事务中 · {tx.changes} 行</strong>
            <button disabled={busy || q.pending} onClick={() => q.control('commit')}>
              提交
            </button>
            <button disabled={busy || q.pending} onClick={() => q.control('rollback')}>
              回滚
            </button>
          </div>
        )}
        <div className="query-toolbar-feedback">
          {!isProduction && (
            <label
              className="query-high-risk-toggle compact"
              title="执行无 WHERE 的 UPDATE/DELETE 或 DROP/TRUNCATE 前弹窗确认"
            >
              <input
                type="checkbox"
                checked={highRiskGuardEnabled}
                onChange={(e) => toggleHighRiskGuard(e.target.checked)}
              />
              <ShieldWarning size={13} />
              <span>防呆拦截</span>
            </label>
          )}
        </div>
      </div>
      {/* SQL 编辑器区域：高度随结果面板显隐动态调整 */}
      <div
        ref={shellRef}
        className={`sql-editor-shell${panel === 'hidden' || panel === 'collapsed' ? ' full-height' : ''}`}
        style={
          panel === 'max'
            ? { display: 'none' }
            : panel === 'open'
              ? { height: `${editorHeightPercent}%` }
              : undefined
        }
      >
        <SqlEditor
          ref={editorRef}
          value={sql}
          onChange={(v) => {
            setSql(v)
            setFormatError('')
          }}
          onCursorChange={setCursorPosition}
          onSelectionChange={setSelectedSql}
          onRunQuery={(_, scope) => void execute({ scope })}
          onFormatSql={formatSql}
          onCompressSql={compressSql}
          tables={selectedDatabase?.tables}
          completionItems={completionCandidates}
          dialect={selectedConnection?.engine}
          placeholder={selectedConnection?.engine === 'MongoDB' ? '输入 MongoDB JSON 命令，如 {"find":"users","limit":20}' :
            selectedConnection?.engine === 'Redis' ? '输入 Redis 命令，如 GET key 或 ["GET","含空格的键"]' :
            `在此输入 SQL 语句…（${shortcutLabel(runKey)} 运行当前，${modKey} + Shift + Enter 运行全部，Shift + Alt + F 格式化）`}
        />
      </div>
      <div className="nx-q nq-status">
        {job ? (
          <strong>
            {job.label} {job.index ? job.index + ' / ' + job.total : ''} · <Elapsed start={job.start} />
          </strong>
        ) : result ? (
          <button title={result.message} data-state={result.status} onClick={() => q.setPanel('open')}>
            {statusText[result.status]} · {result.durationMs} ms · {result.queryCount} 条语句
          </button>
        ) : (
          <span>就绪</span>
        )}
        {q.loading && <button onClick={q.cancel}>正在获取数据 · 停止</button>}
        {q.pending && <strong>有待保存的结果修改</strong>}
        <span className="nq-spacer" />
        <span>
          Ln {cursorPosition.line}, Col {cursorPosition.column}
        </span>
      </div>
      <ResultPanel
        q={q}
        ask={ask}
        confirm={confirm}
        context={contextLabel}
        handleResizeMouseDown={handleResizeMouseDown}
      />
      {request?.type === 'history' ? (
        <QueryHistoryDialog connectionId={request.connectionId} finish={finish} />
      ) : (
        request && <QueryDialog request={request} finish={finish} />
      )}
      {confirmDialog}
    </section>
  )
}
// 执行计时独立组件：只刷新自身，避免每 100ms 重渲染整个查询工作区
function Elapsed({ start }) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    const update = () => setValue(Date.now() - start)
    update()
    const timer = setInterval(update, 100)
    return () => clearInterval(timer)
  }, [start])
  return <>{(value / 1000).toFixed(1)} s</>
}
export default QueryWorkspace
