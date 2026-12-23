import { TablePicker, TransferSteps } from './TransferSteps'
import { memo, useMemo, useState } from 'react'
import { ArrowRight, Play, ArrowLeft } from '@phosphor-icons/react'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { getPreference } from '../../stores/usePreferences'
import { usePlanPreview } from './usePlanPreview'
import { Endpoints, usePair, Mapping, defaultMap, Check, Condition, filterOf } from './fields'
import { useJob, locationName } from './jobs'
import { ToolError, ToolSearch } from './ToolControls'
import { JobBar } from './TaskCenter'

import ToolProgress, { loadingMessage } from './ToolProgress'
import TransferSql from './TransferSql'

export default function Transfer(tools) {
  const initial = tools.config
  const [scope, setScope] = useState(
    initial.scope || (tools.initialSource?.databaseName && !tools.initialSource?.tableName ? 'all' : 'single')
  )
  const [choosing, setChoosing] = useState(!!initial.recovery)
  const single = scope === 'single'
  const [selected, select] = useState(initial.selected || [])
  const [renames, rename] = useState(initial.renames || {})
  const [search, setSearch] = useState('')
  const [content, setContent] = useState(initial.content || 'both')
  const [dataStrategy, setStrategy] = useState(initial.content === 'data' && initial.strategy
    ? initial.strategy : getPreference('transferWrite') || 'replace')
  const rebuilding = content === 'both'
  const strategy = rebuilding ? 'rebuild' : content === 'structure' ? 'append' : dataStrategy
  const [conflicts, setConflicts] = useState(initial.conflicts || 'pause')
  const [useSnapshot, setSnapshot] = useState(!!initial.snapshot)
  const [useSegments, setSegments] = useState(!!initial.segmented)
  const [batchSize, batch] = useState(initial.batchSize || getPreference('batchSize') || 1000)
  const [timeout, seconds] = useState(initial.timeout ?? 0)
  const [onError, errors] = useState(initial.onError || getPreference('transferError'))
  const [indexes, setIndexes] = useState(initial.indexes ?? true)
  const [foreignKeys, setFK] = useState(initial.foreignKeys || false)
  const [condition, filter] = useState(initial.condition || {})
  const [custom, map] = useState(initial.custom || null)
  const [plan, preview] = useState(null)
  const { progress: checking, cancel, start } = usePlanPreview(tools)
  const loading = !!checking
  const [confirmed, confirm] = useState(false)
  const [namesConfirmed, confirmNames] = useState(false)
  const [scopeConfirmed, confirmScope] = useState(false)
  const renamed = plan?.steps.filter((step) => step.source.tableName !== step.target.tableName) || []
  const [result, finish] = useState(null)
  const { committed, skipped } = useMemo(() => ({
    committed: new Set(result?.committed),
    skipped: new Set(result?.skipped)
  }), [result])
  const [recovery, setRecovery] = useState(initial.recovery || null)
  function reset(side, field) {
    job.reset()
    if (side !== 'target') {
      setRecovery(null)
      filter({})
      select([])
      rename({})
    }
    if (side !== 'target' || field === 'tableName') renameSingle('')
    map(null)
    preview(null)
    confirm(false)
    finish(null)
  }
  const pair = usePair(tools, single, reset)
  const { source, target } = pair
  const waiting = [loadingMessage(source, '源端'), loadingMessage(target, '目标端')]
    .filter(Boolean)
    .join('，')
  const [targetName, renameSingle] = useState(initial.targetName || '')
  const existing = targetName.trim()
    ? target.tables.find((t) => t.name === targetName.trim())
    : target.table || target.tables.find((t) => t.name === source.tableName)
  const mapping = rebuilding ? defaultMap(source.table, null) : custom ?? defaultMap(source.table, existing)
  const canSegment = single && content !== 'structure' && (rebuilding || strategy === 'append') &&
    source.engine === target.engine && !filterOf(condition)
  const segmented = canSegment && useSegments
  const snapshot = !segmented && content !== 'structure' && useSnapshot
  const config = {
    ...pair.config,
    scope,
    selected,
    renames,
    targetName,
    content,
    strategy,
    conflicts, snapshot, segmented,
    batchSize,
    timeout,
    onError,
    indexes,
    foreignKeys,
    condition,
    custom: rebuilding ? null : custom,
  }
  const job = useJob(tools, config, cancel)
  const selectedNames = useMemo(() => new Set(selected), [selected])
  const picked = useMemo(
    () => source.tables.filter((t) => scope === 'all' || selectedNames.has(t.name)),
    [source.tables, scope, selectedNames]
  )
  const missing = useMemo(() => {
    if (scope !== 'multi' || !source.ready || waiting || picked.length === selectedNames.size) return []
    const found = new Set(picked.map((t) => t.name))
    return selected.filter((name) => !found.has(name))
  }, [scope, source.ready, waiting, picked, selected, selectedNames])
  const targetOf = (name) => Object.hasOwn(renames, name) ? renames[name] : name
  const pairs = single
    ? [
        {
          source: source.tableName,
          target: targetName.trim() || target.tableName || source.tableName,
          mapping: content === 'structure' ? undefined : mapping.filter((r) => r.target),
          filter: content === 'structure' ? null : filterOf(condition),
        },
      ]
    : picked.map((t) => ({
        source: t.name,
        target: targetOf(t.name),
        missingOnly: recovery?.missingOnly?.includes(t.name)
      }))
  const sourceNames = new Set(pairs.map((p) => p.source).filter(Boolean))
  const conflict = pair.sameDatabase && pairs.some((p) => sourceNames.has(p.target))
  const dropCount = plan?.steps.filter((s) => s.dropSql).length || 0
  const replacing = dropCount > 0 || strategy === 'replace'
  const invalidTarget = pairs.some((p) => !p.target?.trim())
  const invalidLimits = !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10000 ||
    !Number.isSafeInteger(timeout) || timeout < 0
  const review = plan?.steps.filter(
    (s) => !rebuilding && s.exists &&
      (recovery?.uncertain === s.target.tableName || recovery?.createdOnly?.includes(s.target.tableName))
  ) || []
  const currentStep = plan?.steps[job.live?.tableIndex - 1]
  const crossEngine = source.engine && target.engine && source.engine !== target.engine
  const ignored = plan?.steps.flatMap((s) => s.ignored || []) || []
  const warnings = plan?.steps.flatMap((s) => (s.warnings || []).map((w) => s.target.tableName + ' · ' + w)) || []
  const needsReview = !!(review.length || ignored.length || warnings.length)
  const canRun = confirmed && (!renamed.length || namesConfirmed) && (!needsReview || scopeConfirmed)
  async function prepare() {
    if (loading || waiting || job.busy || missing.length || invalidLimits || invalidTarget) return
    job.reset()
    confirmNames(false)
    confirmScope(false)
    confirm(false)
    try {
      const input = {
        ...pair.config,
        mode: 'transfer',
        showTypes: !!crossEngine,
        resumeId: recovery?.resumeId, conflicts, snapshot, segmented,
        pairs,
        content,
        strategy,
        indexes,
        foreignKeys,
        batchSize: Number(batchSize),
        timeout: Number(timeout),
        onError,
      }
      const res = await start(input)
      if (res && !res.pending) throw new Error('请重启 Nexora 加载新版数据传输服务，再重新检查。')
      if (res) preview({ ...input, steps: res.steps, planId: res.planId, deferred: res.deferred, mysqlTarget: res.mysqlTarget })
    } catch (e) {
      job.setError(e.message)
    }
  }
  async function execute() {
    if (!canRun || job.busy || result) return
    const { planId, batchSize, timeout, onError } = plan
    await job.submit(
      'transfer',
      { planId, batchSize, timeout, onError, acknowledged: confirmed, reviewed: scopeConfirmed, rebuildConfirmed: confirmed && dropCount > 0 },
      async (res) => {
        if (res.reconfigure && res.remaining?.length) back(res)
        else {
          finish(res)
        }
        await useConnectionStore
          .getState()
          .actions.refreshDatabase(plan.target.connectionId, plan.target.databaseName)
      }
    )
  }
  function back(retry = null) {
    setChoosing(true)
    if (retry) {
      setRecovery(retry)
      setSearch('')
      if (!single) {
        setScope('multi')
        select(retry.remaining)
      }
    } else if (result?.success) {
      setRecovery(null)
    }
    preview(null)
    finish(null)
    confirm(false)
    job.reset()
  }
  const pending = recovery && new Set(recovery.remaining)
  const available = source.tables.filter(
    (t) => (!pending || pending.has(t.name)) && t.name.toLowerCase().includes(search.toLowerCase())
  )
  const step = result || job.busy ? 3 : plan || loading ? 2 : choosing ? 1 : 0
  const path = [source, target].map((db) => locationName({ ...db, tableName: '' })).join(' → ')
  return (
    <div className="wb-page wb-transfer">
      <header className="wb-line">
        <h2>数据传输</h2>
        <TransferSteps step={step} />
      </header>
      <ToolProgress
        job={job}
        pending={checking}
        onCancelPreview={checking ? cancel : undefined}
        label={checking ? '检查与确认' : undefined}
        waiting={waiting}
        unit={checking ? 'tables' : 'rows'}
      >
        {step === 3 && plan && <TransferSql job={job} steps={plan.steps} pair={pair} />}
      </ToolProgress>
      {job.live?.sqlPhase === 'table' && currentStep && (
        <details className="wb-panel">
          <summary>查看 {currentStep.target.tableName} 的传输计划</summary>
          <p>本次错误无法在原语句处继续。请核对目标表和下方计划，再选择如何处理当前表。</p>
          <pre className="wb-scroll">
            {[currentStep.dropSql, ...currentStep.ddl, currentStep.content !== 'structure' && currentStep.sql, currentStep.insertTemplate]
              .filter(Boolean).join('\n')}
          </pre>
        </details>
      )}
      {step === 0 ? (
        <>
          <Endpoints pair={pair} disabled={!!recovery} />
          <div className="wb-line">
            <button
              className="wb-end wb-primary"
              disabled={!source.ready || !target.ready || !!waiting}
              onClick={() => setChoosing(true)}
            >
              选择对象 <ArrowRight />
            </button>
          </div>
        </>
      ) : loading ? (
        <strong>{path}</strong>
      ) : !plan ? (
        <fieldset className="wb-stack" disabled={loading || job.busy}>
          <div className="wb-line">
            <strong>{path}</strong>
            {target.environment === 'production' && <strong data-tone="danger">生产环境</strong>}
          </div>
          {recovery && (
            <div className="wb-panel wb-stack" role="status">
              <strong>
                已排除 {recovery.committed.length} 张已提交表
                {recovery.skipped?.length ? `和 ${recovery.skipped.length} 张无数据的表` : ''}，待核对 {recovery.remaining.length} 张。
              </strong>
              <span>{recovery.errors?.[0] || recovery.message}</span>
              {!!recovery.missingOnly?.length && (
                <span>将实时核对 {recovery.missingOnly.length} 张旧版跳过的空表，{rebuilding ? '按源表重新建表。' : '仅补建缺失的表。'}</span>
              )}
              {recovery.checkpoint && <strong>当前表已分段提交 {recovery.checkpoint.rows} 行，将从已保存的主键断点继续。</strong>}
              {recovery.uncertain && !rebuilding && (
                <strong data-tone="danger">{recovery.uncertain} 的提交结果待核对，直接追加可能重复写入。</strong>
              )}
              {!!recovery.createdOnly?.length && !rebuilding && (
                <span>已建表但数据未完成的目标表有 {recovery.createdOnly.join('、')}。重新检查后会使用已有表。</span>
              )}
              <span>{rebuilding ? '只处理待传输的表，已提交的表不会再次删除。' : '请核对目标表名和写入方式，再重新预览。'}</span>
            </div>
          )}
          <div className="wb-line">
            {Object.entries({ single: '单表', multi: '多表', all: '整库 / 模式' }).map(([k, v]) => (
              <button
                key={k}
                disabled={!!recovery && scope !== k}
                aria-pressed={scope === k}
                onClick={() => {
                  if (scope === k) return
                  setScope(k)
                  reset()
                }}
              >
                {v}
              </button>
            ))}
            <select
              aria-label="传输内容"
              disabled={!!recovery?.checkpoint}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            >
              <option value="both">结构和数据</option>
              <option value="data">仅数据</option>
              <option value="structure">仅结构</option>
            </select>
            {rebuilding && !recovery?.checkpoint && <strong data-tone="danger">同名目标表将删除并按源表结构重建</strong>}
            {content === 'data' && (
              <select aria-label="写入方式" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                <option value="append">追加数据</option>
                <option value="replace">清空后写入</option>
                <option value="update">仅更新匹配主键</option>
                <option value="upsert">插入或更新</option>
              </select>
            )}
          </div>
          {single && (
            <div className="wb-panel wb-line">
              <TablePicker db={source} disabled={!!recovery} />
              <ArrowRight />
              <TablePicker db={target} target disabled={!!recovery} />
            </div>
          )}
          <ToolError>{source.error || target.error}</ToolError>
          {!source.tables.length && !waiting && <ToolError>源数据库没有可传输的表</ToolError>}
          {single && source.table && target.ready && !target.tableName && (
            <div className="wb-line">
              <label>
                目标表名{' '}
                <input
                  disabled={!!recovery}
                  value={targetName}
                  onChange={(e) => {
                    renameSingle(e.target.value)
                    map(null)
                  }}
                  placeholder={source.tableName}
                />
              </label>
              <small>{existing ? rebuilding ? '将删除并重建已有目标表' : '已有目标表' : content === 'data' ? '仅数据需要已有目标表' : '将创建新表'} · 留空时与源表同名</small>
            </div>
          )}
          <ToolError>{conflict && '不能把选中的源表作为目标表'}</ToolError>
          <ToolError>{!!pairs.length && invalidTarget && (!single || source.table) && '请填写目标表名'}</ToolError>
          <ToolError>{invalidLimits && '每批行数需为 1 至 10000 的整数，超时需为非负整数'}</ToolError>
          {!!missing.length && (
            <div className="wb-line">
              <ToolError>以下已选源表当前不可用，请核对连接和模式。{missing.join('、')}</ToolError>
              <button onClick={() => select(picked.map((t) => t.name))}>移除不可用表</button>
            </div>
          )}
          {pair.ready && single && content !== 'structure' && (
            <>
              {!recovery?.checkpoint && <Condition value={condition} change={filter} columns={source.table?.columns} />}
              {!rebuilding && <Mapping
                rows={mapping}
                set={map}
                columns={(existing ?? source.table)?.columns}
                locked={!existing}
              />}
            </>
          )}
          {!single && source.ready && (
            <>
              <div className="wb-line">
                <ToolSearch value={search} onChange={setSearch} placeholder="搜索表名" />
                {scope === 'multi' && (
                  <>
                    <button
                      onClick={() => select([...new Set([...selected, ...available.map((t) => t.name)])])}
                    >
                      全选匹配
                    </button>
                    <button
                      onClick={() => {
                        const next = new Set(selected)
                        for (const { name } of available) {
                          if (next.has(name)) next.delete(name)
                          else next.add(name)
                        }
                        select([...next])
                      }}
                    >
                      反选匹配
                    </button>
                    <button onClick={() => select([])}>清空选择</button>
                  </>
                )}
                已选 {picked.length} 张
              </div>
              <div className="wb-scroll wb-map">
                <table>
                  <thead>
                    <tr>
                      <th>源表</th>
                      <th>目标表</th>
                    </tr>
                  </thead>
                  <tbody>
                    {available.map((t) => (
                      <tr key={t.name}>
                        <td>
                          <Check
                            disabled={scope === 'all'}
                            value={scope === 'all' || selectedNames.has(t.name)}
                            set={(on) =>
                              select(on ? [...selected, t.name] : selected.filter((n) => n !== t.name))
                            }
                          >
                            {t.name}
                          </Check>
                        </td>
                        <td>
                          <input
                            disabled={!!recovery}
                            value={targetOf(t.name)}
                            onChange={(e) => rename({ ...renames, [t.name]: e.target.value })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="wb-panel wb-stack">
            {content !== 'data' && (
              <div className="wb-line">
                <strong>新建表</strong>
                <Check value={indexes} set={setIndexes}>
                  复制索引
                </Check>
                <Check value={foreignKeys} set={setFK}>
                  复制外键
                </Check>
                <small>{recovery?.checkpoint ? '已建表并保存断点，续传不会再次删除该表。' : rebuilding
                  ? '按源表结构建表，空表也会重建。旧表中的数据、额外字段和触发器不会保留。'
                  : '仅创建缺少的表，请避开同名目标表。'}</small>
              </div>
            )}
            <div className="wb-line">
              <label>
                每批行数{' '}
                <input
                  type="number"
                  min="1"
                  max="10000"
                  value={batchSize}
                  onChange={(e) => batch(+e.target.value)}
                />
              </label>
              <label>
                超时（秒，0 不限）
                <input type="number" min="0" value={timeout} onChange={(e) => seconds(+e.target.value)} />
              </label>
              {strategy === 'append' && content !== 'structure' && (
                <label>已有主键冲突
                  <select aria-label="已有主键冲突" value={conflicts} onChange={(e) => setConflicts(e.target.value)}>
                    <option value="pause">{onError === 'pause' ? '暂停并确认' : '按传输失败策略处理'}</option>
                    <option value="skip">跳过重复行</option>
                    <option value="update">更新已有行</option>
                  </select>
                </label>
              )}
              <select aria-label="传输失败时" value={onError} onChange={(e) => errors(e.target.value)}>
                <option value="pause">出错暂停，可修改 SQL</option>
                <option value="stop">出错后停止</option>
                <option value="skip">跳过失败表</option>
              </select>
            </div>
            {content !== 'structure' && (
              <div className="wb-line">
                <Check disabled={segmented || (pair.sameDatabase && source.engine === 'SQLite')} value={snapshot} set={setSnapshot}>源库一致性快照</Check>
                {canSegment && <Check value={segmented} disabled={!!recovery?.checkpoint} set={setSegments}>按主键分段提交</Check>}
                <small>{segmented
                  ? '仅支持单列整数主键。每批独立提交，停止后已提交的批次会保留。请保持源表稳定。'
                  : snapshot ? '本次执行共用一个源库读事务，续传时会建立新快照。' : '默认逐表读取、整表提交。'}</small>
              </div>
            )}
          </div>
          <div className="wb-line">
            <button
              onClick={() => {
                job.reset()
                setChoosing(false)
              }}
            >
              <ArrowLeft />
              配置连接
            </button>
            <button
              className="wb-end wb-primary"
              disabled={
                !!waiting ||
                !pair.ready ||
                !pairs.length ||
                (single && !rebuilding && !!target.tableName && !target.table) ||
                conflict ||
                !!missing.length ||
                invalidTarget ||
                invalidLimits
              }
              onClick={prepare}
            >
              检查与确认
              <ArrowRight />
            </button>
          </div>
        </fieldset>
      ) : (
        <>
          <div className="wb-panel wb-stack">
            <strong>
              {path}
              {target.environment === 'production' && <strong data-tone="danger"> · 生产环境</strong>}
            </strong>
            {result && (
              <div className="wb-line" role="status">
                <strong>{result.message}</strong>
              </div>
            )}
            <span>
              已检查 {plan.steps.length}{' '}
              张表的结构。{segmented ? '按主键分段提交。' : '按预览计划逐表提交，已完成的表不会随下一张表失败而回滚。'}
            </span>
            {!pair.sameDatabase && (
              <span>
                跨库迁移 · {source.engine} 读取 → {target.engine} 写入。
                {crossEngine ? '展开表可核对字段类型和两端 SQL。' : '请核对源库和目标库的名称及写入方向。'}
              </span>
            )}
            {renamed.length > 0 && (
              <div className="wb-stack">
                <strong data-tone="danger">有 {renamed.length} 张目标表与源表名称不同</strong>
                <pre className="wb-scroll" style={{ maxHeight: 120 }}>
                  {renamed.map((step) => step.source.tableName + ' → ' + step.target.tableName).join('\n')}
                </pre>
                {!result && !job.busy && (
                  <Check value={namesConfirmed} set={confirmNames} disabled={job.busy}>
                    确认使用以上不同的目标表名
                  </Check>
                )}
              </div>
            )}
            {!!plan.deferred?.length && <span>本次未选择的 {plan.deferred.length} 张表将保留在待处理列表。</span>}
            {segmented && <strong data-tone="danger">每批独立提交，停止只回滚当前批。断点续传要求源主键和数据保持稳定。</strong>}
            {snapshot && <span>本次执行使用一致性快照。已完成的历史任务不属于本次快照。</span>}
            {content !== 'structure' && strategy === 'append' && <span>已有主键冲突时，{conflicts === 'skip' ? '仅插入新行，保留已有记录' : conflicts === 'update' ? '将按主键更新已有记录' : onError === 'pause' ? '暂停并确认处理方式' : '按传输失败策略处理'}。</span>}
            {dropCount > 0 && (
              <strong data-tone="danger">
                {result ? '本次计划' : '确认后将'}删除并重建 {dropCount} 张旧目标表。旧数据、原表结构和触发器不会保留。源查询无数据时，新表为空。{single && condition.column && '已设置筛选条件，重建后只写入匹配的数据。'}
                {plan.mysqlTarget && 'MySQL 删除和建表立即生效，后续写入失败也无法回滚旧表。'}
              </strong>
            )}
            {strategy === 'replace' && (
              <strong data-tone="danger">
                源查询有数据时，清空后写入会删除目标表的全部已有数据，包括源端筛选范围以外的记录。
              </strong>
            )}
            {!result && content === 'data' && (
              <span>源查询无数据时自动跳过数据传输，保留已有数据。</span>
            )}
            {needsReview && (
              <div className="wb-stack">
                {!!warnings.length && <details open={warnings.length <= 5}>
                  <summary data-tone="danger">需核对 {warnings.length} 项写入和结构风险</summary>
                  <pre className="wb-scroll" style={{ maxHeight: 150 }}>{warnings.join('\n')}</pre>
                </details>}
                {!!ignored.length && <strong data-tone="danger">以下源字段不会写入目标表。{ignored.join('、')}</strong>}
                {!!review.length && <strong data-tone="danger">
                  请核对上次执行后的目标数据，防止重复写入或覆盖已有记录。{review.map((s) => s.target.tableName).join('、')}
                </strong>}
                {!result && !job.busy && <Check value={scopeConfirmed} set={confirmScope}>已核对以上内容，确认按当前计划执行</Check>}
              </div>
            )}
            <div className="wb-scroll wb-plan">
              {plan.steps.map((step) => (
                <PlanTable
                  key={step.target.tableName}
                  step={step}
                  content={content}
                  strategy={strategy}
                  initialOpen={plan.steps.length === 1}
                  committed={committed.has(step.target.tableName) || job.live?.tableStates?.[step.target.tableName] === 'committed'}
                  skipped={skipped.has(step.target.tableName) || job.live?.tableStates?.[step.target.tableName] === 'empty'}
                  uncertain={result?.uncertain === step.target.tableName}
                  createdOnly={result?.createdOnly?.includes(step.target.tableName)}
                />
              ))}
            </div>
            {result?.errors?.map((e) => (
              <ToolError key={e}>{e}</ToolError>
            ))}
            <div className="wb-line">
              {(!result || result.success || !result.remaining?.length) && (
                <button disabled={job.busy} onClick={() => back()}>
                  <ArrowLeft />
                  返回选择对象
                </button>
              )}
              {result
                ? !result.success &&
                  !!result.remaining?.length && (
                    <button className="wb-primary" disabled={job.busy} onClick={() => back(result)}>
                      修改配置后继续（{result.remaining.length} 张待处理）
                    </button>
                  )
                : !job.busy && (
                    <>
                      <Check value={confirmed} set={confirm} disabled={job.busy}>
                        {dropCount ? '我确认删除并重建以上 ' + dropCount + ' 张旧目标表' : '我已核对目标和写入范围'}
                      </Check>
                      <button
                        className={replacing ? 'wb-danger' : 'wb-primary'}
                        disabled={job.busy || !canRun}
                        onClick={execute}
                      >
                        <Play />
                        开始传输
                      </button>
                    </>
                  )}
            </div>
          </div>
        </>
      )}
      {!job.busy && !loading && <JobBar job={job} />}
    </div>
  )
}

// 多表预览只渲染摘要，展开时再生成 SQL 和字段映射文本。
const PlanTable = memo(function PlanTable({ step, content, strategy, initialOpen, committed, skipped, uncertain, createdOnly }) {
  const [open, setOpen] = useState(initialOpen)
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {step.source.tableName} → {step.target.tableName}　
        {skipped ? (
          <span data-tone="completed">
            {step.dropSql ? '目标表已重建' : step.exists ? '目标表已存在，保留原有数据' : '目标表已创建'} · 源查询无数据，已自动跳过数据传输
          </span>
        ) : (
          <>
            {step.dropSql ? '删除旧表并重建' : step.exists ? '已有表' : '新建表'} ·{' '}
            {content === 'structure'
              ? '仅结构'
              : { rebuild: step.exists ? '从断点继续写入' : '全量写入', append: '追加', replace: '清空后写入', update: '更新', upsert: '插入或更新' }[strategy]}
          </>
        )}
        {step.conversion ? ' · 跨引擎建表，请核对类型、默认值和自增属性' : ''}
        {committed ? ' · 已提交' : uncertain ? ' · 提交结果待核对' : createdOnly ? ' · 已建表，数据未提交' : ''}
      </summary>
      {open && (
        <>
          {!!step.generatedColumns?.length && (
            <p>生成列由目标库自动计算，不直接写入。涉及字段为 {step.generatedColumns.join('、')}</p>
          )}
          <pre>
            {[
              step.dropSql,
              ...step.ddl,
              content !== 'structure' ? step.sql : '',
              step.insertTemplate || '',
              content !== 'structure' && step.mapping.map((m) =>
                m.sourceType ? `${m.source} (${m.sourceType}) → ${m.target} (${m.targetType})` : m.source + ' → ' + m.target
              ).join(step.mapping[0]?.sourceType ? '\n' : '，'),
            ].filter(Boolean).join('\n')}
          </pre>
        </>
      )}
    </details>
  )
})
