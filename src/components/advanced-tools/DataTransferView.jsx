import { getPreference } from '../../stores/usePreferences'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowLeft,
  Check,
  CheckCircle,
  Info,
  Play,
  Stop,
  Warning,
  Table,
  Database
} from '@phosphor-icons/react'
import {
  DatabaseFields,
  DatabaseTitle,
  ToolError,
  ToolSearch,
  ToolTable,
  ToolEmpty,
  useToolDatabase
} from './ToolControls'
import { useDataTransfer } from './useDataTransfer'
import TransferRecovery from './TransferRecovery'

export default function DataTransferView(tools) {
  const [single, setSingle] = useState(!tools.initialSource?.databaseName || !!tools.initialSource?.tableName)
  const [clearTarget, setClearTarget] = useState(() => getPreference('transferWrite') === 'replace')
  const target = useToolDatabase(tools, { withTables: true, onChange: resetOptions })
  const source = useToolDatabase(tools, {
    initial: tools.initialSource,
    withTables: true,
    onChange: () => target.chooseTable('')
  })
  const job = useDataTransfer({
    source,
    target,
    single,
    clearTarget,
    loadTables: tools.loadTables,
    onBusyChange: tools.onBusyChange
  })
  const { plan, progress, result, failure } = job
  const step = !plan ? 0 : progress ? 2 : 1

  const page = useRef(null)
  useLayoutEffect(() => {
    const viewport = page.current?.closest('.nx-toolbox-view')
    if (viewport) viewport.scrollTop = 0
  }, [step, failure, result])

  function resetOptions() {
    setClearTarget(getPreference('transferWrite') === 'replace')
    job.clearError()
  }

  return (
    <div className="nx-transfer" ref={page}>
      <ol className="nx-transfer-steps" aria-label="数据传输">
        {['配置传输', '确认计划', result ? '传输结果' : '执行传输'].map((title, index) => (
          <li
            key={index}
            aria-current={step === index ? 'step' : undefined}
            className={index < step ? 'done' : ''}
          >
            <span>{index < step ? <Check weight="bold" /> : index + 1}</span>
            {title}
          </li>
        ))}
      </ol>
      {!plan ? (
        <>
          <div className="nx-transfer-scope">
            <strong>传输范围</strong>
            <div className="nx-tool-switch" role="group" aria-label="传输范围">
              <button
                type="button"
                disabled={job.preparing}
                aria-pressed={single}
                onClick={() => {
                  setSingle(true)
                  resetOptions()
                }}
              >
                <Table />
                单表
              </button>
              <button
                type="button"
                disabled={job.preparing}
                aria-pressed={!single}
                onClick={() => {
                  setSingle(false)
                  resetOptions()
                }}
              >
                <Database />
                整库
              </button>
            </div>
            <small>
              {single ? '目标表默认与源表同名，缺少时自动建表' : '传输源库的全部数据表，按表名匹配目标库'}
            </small>
          </div>
          <div className="nx-transfer-endpoints">
            <section className="nx-tool-panel">
              <DatabaseTitle side="source" />
              <DatabaseFields db={source} side="source" withTable={single} disabled={job.preparing} />
            </section>
            <ArrowRight className="nx-transfer-direction" weight="bold" />
            <section className="nx-tool-panel">
              <DatabaseTitle side="target" />
              <DatabaseFields db={target} side="target" withTable={single} matchByName disabled={job.preparing} />
            </section>
          </div>
          <div className="nx-tool-panel nx-transfer-write">
            <div>
              <strong>已有表写入方式</strong>
              <small>
                {clearTarget
                  ? '写入前删除目标表中的全部记录，此操作无法撤销'
                  : '保留目标表中的现有记录，遇到写入错误时暂停'}
              </small>
            </div>
            <div className="nx-tool-switch" role="group" aria-label="已有表写入方式">
              <button
                type="button"
                aria-pressed={!clearTarget}
                disabled={job.preparing}
                onClick={() => setClearTarget(false)}
              >
                追加数据
              </button>
              <button
                type="button"
                className="is-danger"
                aria-pressed={clearTarget}
                disabled={job.preparing}
                onClick={() => setClearTarget(true)}
              >
                清空后写入
              </button>
            </div>
          </div>
          <ToolError>
            {job.error || (job.conflict && (single ? '源表和目标表不能相同' : '整库传输需要选择不同的数据库'))}
          </ToolError>
          <footer className="nx-tool-actions">
            <button
              type="button"
              className="nx-tool-primary"
              disabled={!job.ready || job.preparing}
              onClick={job.prepareTransfer}
            >
              {job.preparing ? '正在准备…' : '预览传输计划'}
              <ArrowRight />
            </button>
          </footer>
        </>
      ) : (
        <>
          <div className="nx-transfer-path nx-tool-panel">
            <div>
              <DatabaseTitle side="source" />
              <strong title={plan.sourceLabel}>{plan.sourceLabel}</strong>
            </div>
            <ArrowRight weight="bold" />
            <div>
              <DatabaseTitle side="target" />
              <strong title={plan.targetLabel}>{plan.targetLabel}</strong>
            </div>
          </div>
          {progress && <TransferProgress job={job} />}
          {failure && <TransferRecovery failure={failure} decide={job.decide} target={target} />}
          <ToolError>{result?.error || job.error}</ToolError>
          <TransferTable key={step} plan={plan} progress={progress} result={result} paused={!!failure} />
          {!progress && <TransferConfirmation job={job} />}
          {result && (
            <footer className="nx-tool-actions">
              <button
                type="button"
                className="nx-tool-primary"
                onClick={() => {
                  job.goBack()
                  resetOptions()
                }}
              >
                返回配置
              </button>
            </footer>
          )}
        </>
      )}
    </div>
  )
}

function TransferConfirmation({ job }) {
  const { plan, executeTransfer, goBack } = job
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <>
      {plan.clearTarget && (
        <label className="nx-transfer-warning">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          我确认清空计划中标记为“清空后写入”的目标表，原有数据无法恢复
        </label>
      )}
      <footer className="nx-tool-actions">
        <button type="button" className="nx-tool-secondary" onClick={goBack}>
          <ArrowLeft />
          返回修改
        </button>
        <button
          type="button"
          className={plan.clearTarget ? 'nx-tool-primary is-danger' : 'nx-tool-primary'}
          disabled={plan.clearTarget && !acknowledged}
          onClick={executeTransfer}
        >
          <Play weight="fill" />
          确认传输
        </button>
      </footer>
    </>
  )
}

function TransferTable({ plan, progress, result, paused }) {
  const [search, setSearch] = useState('')
  const { pairs, clearTarget } = plan
  const term = search.trim().toLowerCase()
  const createCount = pairs.filter((pair) => pair.action === 'create').length
  const skipped = new Set(progress?.skipped)
  const match = (pair) =>
    !term || pair.sourceTable.toLowerCase().includes(term) || pair.targetTable.toLowerCase().includes(term)
  const rows = pairs.filter(match)
  function renderRow(pair) {
    const index = pairs.indexOf(pair)
    const create = pair.action === 'create'
    let status = ''
    if (progress) {
      if (skipped.has(pair.sourceTable)) status = '已跳过'
      else if (index < progress.completedTables) status = '已完成'
      else if (result) status = '未完成'
      else status = index === progress.completedTables ? (paused ? '已暂停' : '处理中') : '等待中'
    }
    return (
      <tr key={pair.sourceTable}>
        <td title={pair.sourceTable} className="nx-tool-name">
          {pair.sourceTable}
        </td>
        <td title={pair.targetTable} className="nx-tool-name">
          {pair.targetTable}
        </td>
        <td>
          <span className="nx-tool-tag" data-tone={create ? 'primary' : clearTarget ? 'danger' : 'success'}>
            {create ? '新建并写入' : clearTarget ? '清空后写入' : '追加数据'}
          </span>
        </td>
        {progress && <td>{status}</td>}
      </tr>
    )
  }
  return (
    <section className="nx-tool-panel nx-tool-results">
      <header>
        <strong>表映射</strong>
        <span>共 {pairs.length} 张表</span>
        <span>新建 {createCount} 张</span>
        {pairs.length > createCount && (
          <span>
            {clearTarget ? '清空后写入' : '追加数据'} {pairs.length - createCount} 张
          </span>
        )}
        {pairs.length > 8 && <ToolSearch value={search} onChange={setSearch} placeholder="搜索表名" />}
      </header>
      {rows.length ? (
        <ToolTable
          key={search}
          rows={rows}
          renderRow={renderRow}
          headers={
            <>
              <th>源数据表</th>
              <th>目标数据表</th>
              <th className="nx-action-column">写入方式</th>
              {progress && <th className="nx-status-column">进度</th>}
            </>
          }
        />
      ) : (
        <ToolEmpty icon={Table} title="没有匹配项" />
      )}
    </section>
  )
}

function TransferProgress({ job }) {
  const { progress, result, failure, stop, cancelling } = job
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (result) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [result])
  const seconds = Math.max(0, Math.floor((result?.elapsed ?? now - progress.startedAt) / 1000))
  const percent = Math.floor((100 * progress.completedTables) / progress.totalTables)
  const titles = {
    stopped: '已停止传输',
    partial: '传输结束，部分表已跳过',
    success: '数据传输完成',
    error: '数据传输失败'
  }
  const title = result ? titles[result.status] : failure ? '传输已暂停' : cancelling ? '正在停止…' : '正在传输数据'
  const Icon = result?.status === 'success' ? CheckCircle : result || failure ? Warning : Info
  return (
    <section className="nx-tool-panel nx-transfer-progress">
      <header>
        <strong role="status">
          <Icon weight="duotone" />
          {title}
        </strong>
        <span>{percent}%</span>
        {!result && !failure && (
          <button type="button" className="nx-tool-secondary is-danger" disabled={cancelling} onClick={stop}>
            <Stop weight="fill" />
            停止传输
          </button>
        )}
      </header>
      {!result && (
        <div className="nx-transfer-current">
          {progress.currentAction === 'create' ? '正在创建表' : '当前表'} · {progress.currentTable} ·{' '}
          {progress.currentTableRows.toLocaleString()} 行
        </div>
      )}
      <progress value={progress.completedTables} max={progress.totalTables} aria-label="已处理表数" />
      <div className="nx-transfer-stats">
        <span>
          已处理{' '}
          <b>
            {progress.completedTables} / {progress.totalTables}
          </b>{' '}
          张表
        </span>
        <span>
          新建 <b>{progress.createdTables}</b> 张
        </span>
        <span>
          已写入 <b>{progress.transferredRows.toLocaleString()}</b> 行
        </span>
        <span>
          已跳过 <b>{progress.failedTables}</b> 张
        </span>
        <span>
          耗时{' '}
          <b>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </b>
        </span>
      </div>
    </section>
  )
}
