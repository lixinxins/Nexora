import { TransferSteps, TablePicker } from './TransferSteps'
import { remainingTables, updateSelection } from './transfer-plan.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, ArrowLeft, CheckCircle, Info, Play, Stop, Warning, Table } from '@phosphor-icons/react'
import {
  DatabaseFields,
  DatabaseTitle,
  ToolError,
  ToolSearch,
  ToolTable,
  ToolEmpty,
  useToolDatabase,
} from './ToolControls'
import { useDataTransfer } from './useDataTransfer'
import TransferRecovery from './TransferRecovery'

export default function DataTransferView(tools) {
  const [choosing, setChoosing] = useState(false)
  const [selected, select] = useState(null)
  const [mapping, setMapping] = useState(null)
  const target = useToolDatabase(tools, { withTables: true, onChange: resetOptions })
  const source = useToolDatabase(tools, {
    initial: tools.initialSource,
    withTables: true,
    onChange: resetOptions,
  })
  const names = selected ?? new Set()
  const singleName = names.size === 1 ? [...names][0] : ''
  const job = useDataTransfer({
    source,
    target,
    selected: names,
    mapping,
    loadTables: tools.loadTables,
    onBusyChange: tools.onBusyChange,
  })
  const { plan, progress, result, failure } = job
  const step = progress ? 3 : plan || job.preparing ? 2 : choosing ? 1 : 0
  const path = (db) => [db.label, db.databaseName, db.schemaName].filter(Boolean).join(' / ')
  function chooseObjects() {
    if (!selected) select(new Set(source.tableName ? [source.tableName] : []))
    setChoosing(true)
    job.clearError()
  }
  function changeSelection(next) {
    select(next)
    setMapping(null)
    job.clearError()
  }

  const page = useRef(null)
  useLayoutEffect(() => {
    const viewport = page.current?.closest('.nx-toolbox-view')
    if (viewport) viewport.scrollTop = 0
  }, [failure, result])

  function resetOptions() {
    select(null)
    setMapping(null)
    job.clearError()
  }

  return (
    <div className="nx-transfer" ref={page}>
      <TransferSteps step={step} />
      {step === 0 ? (
        <>
          <div className="nx-transfer-endpoints">
            <section className="nx-tool-panel">
              <DatabaseTitle side="source" />
              <DatabaseFields db={source} side="source" disabled={job.preparing} />
            </section>
            <ArrowRight className="nx-transfer-direction" weight="bold" />
            <section className="nx-tool-panel">
              <DatabaseTitle side="target" />
              <DatabaseFields db={target} side="target" disabled={job.preparing} />
            </section>
          </div>
          <footer className="nx-tool-actions">
            <button className="nx-tool-primary" disabled={!job.ready} onClick={chooseObjects}>
              选择对象 <ArrowRight />
            </button>
          </footer>
        </>
      ) : !plan ? (
        <>
          <strong>
            {path(source)} → {path(target)}
          </strong>
          {job.preparing ? (
            <div className="nx-tool-panel nx-transfer-progress" role="status">
              正在检查表结构 {job.checked} / {names.size}
              <progress value={job.checked} max={names.size} />
            </div>
          ) : (
            <>
              <ObjectList tables={source.tables} selected={names} change={changeSelection} />
              {singleName && (
                <TablePicker
                  target
                  db={target}
                  value={mapping?.target || ''}
                  onChange={(value) => {
                    setMapping({ source: singleName, target: value })
                    job.clearError()
                  }}
                />
              )}
              <small>默认按同名表匹配。缺少目标表时自动建表，不复制外键。</small>
              <strong className="nx-transfer-warning">同名目标表将删除并按源表结构重建，源表为空时新表也为空。</strong>
              <ToolError>
                {job.error || (names.size > 0 && job.conflict && '不能把选中的源表作为目标表')}
              </ToolError>
              <footer className="nx-tool-actions">
                <button className="nx-tool-secondary" onClick={() => setChoosing(false)}>
                  <ArrowLeft />
                  配置连接
                </button>
                <button
                  className="nx-tool-primary"
                  disabled={!job.ready || job.conflict || !names.size}
                  onClick={job.prepareTransfer}
                >
                  检查与确认 <ArrowRight />
                </button>
              </footer>
            </>
          )}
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
              {result.status !== 'success' && (
                <button
                  className="nx-tool-secondary"
                  onClick={() => {
                    select(remainingTables(plan.pairs, progress))
                    job.goBack()
                  }}
                >
                  重新选择未完成的表
                </button>
              )}
              <button
                type="button"
                className="nx-tool-primary"
                onClick={() => {
                  setChoosing(false)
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

function ObjectList({ tables, selected, change }) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const rows = tables.filter((t) => [t.name, t.comment].some((v) => v?.toLowerCase().includes(term)))
  return (
    <section className="nx-tool-panel nx-tool-results">
      <header>
        <strong>
          已选 {selected.size} / {tables.length} 张表
        </strong>
        <ToolSearch value={search} onChange={setSearch} placeholder="搜索表名或注释" />
        <button className="nx-tool-secondary" onClick={() => change(updateSelection(selected, rows, 'all'))}>
          全选匹配
        </button>
        <button
          className="nx-tool-secondary"
          onClick={() => change(updateSelection(selected, rows, 'invert'))}
        >
          反选匹配
        </button>
        <button className="nx-tool-secondary" onClick={() => change(new Set())}>
          清空选择
        </button>
      </header>
      {rows.length ? (
        <ToolTable
          key={search}
          rows={rows}
          headers={
            <>
              <th>源数据表</th>
              <th>表注释</th>
            </>
          }
          renderRow={(t) => (
            <tr key={t.name}>
              <td>
                <label className="nx-transfer-pick">
                  <input
                    type="checkbox"
                    checked={selected.has(t.name)}
                    onChange={() => change(updateSelection(selected, [t], 'invert'))}
                  />
                  {t.name}
                </label>
              </td>
              <td>{t.comment || '—'}</td>
            </tr>
          )}
        />
      ) : (
        <ToolEmpty icon={Table} title={tables.length ? '没有匹配项' : '源数据库没有可传输的表'} />
      )}
    </section>
  )
}

function TransferConfirmation({ job }) {
  const { plan, executeTransfer, goBack } = job
  const blocked = plan.pairs.filter((pair) => pair.error)
  const [acknowledged, setAcknowledged] = useState(false)
  return (
    <>
      {!!blocked.length && <ToolError>{blocked.length} 张表未通过检查，请返回修改后重新检查</ToolError>}
      {!blocked.length && plan.rebuild && (
        <label className="nx-transfer-warning">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          我确认删除并重建计划中已有的目标表，旧表结构和原有数据将被删除
        </label>
      )}
      <footer className="nx-tool-actions">
        <button type="button" className="nx-tool-secondary" onClick={goBack}>
          <ArrowLeft />
          返回修改
        </button>
        <button
          type="button"
          className={plan.rebuild ? 'nx-tool-primary is-danger' : 'nx-tool-primary'}
          disabled={!!blocked.length || (plan.rebuild && !acknowledged)}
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
  const { pairs, rebuild } = plan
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
          <span className="nx-tool-tag" data-tone={create ? 'primary' : rebuild ? 'danger' : 'success'}>
            {create ? '新建并写入' : '删除并重建'}
          </span>
        </td>
        <td className="nx-tool-name">{progress ? status : pair.error || '通过'}</td>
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
            删除并重建 {pairs.length - createCount} 张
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
              <th>{progress ? '进度' : '结构检查'}</th>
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
    error: '数据传输失败',
  }
  const title = result
    ? titles[result.status]
    : failure
      ? '传输已暂停'
      : cancelling
        ? '正在停止…'
        : '正在传输数据'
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
