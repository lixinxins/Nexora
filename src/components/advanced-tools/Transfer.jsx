import { useState } from 'react'
import { ArrowRight, Play, ArrowLeft } from '@phosphor-icons/react'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { getPreference } from '../../stores/usePreferences'
import { usePlanPreview } from './usePlanPreview'
import { Endpoints, usePair, Mapping, defaultMap, Check, Condition, filterOf } from './fields'
import { useJob, locationName } from './jobs'
import { ToolError, ToolSearch } from './ToolControls'
import { JobBar } from './TaskCenter'

import ToolProgress, { loadingMessage } from './ToolProgress'

export default function Transfer(tools) {
  const initial = tools.config
  const [scope, setScope] = useState(
    initial.scope || (tools.initialSource?.databaseName && !tools.initialSource?.tableName ? 'all' : 'single')
  )
  const single = scope === 'single'
  const [selected, select] = useState(initial.selected || [])
  const [renames, rename] = useState(initial.renames || {})
  const [search, setSearch] = useState('')
  const [content, setContent] = useState(initial.content || 'both')
  const [strategy, setStrategy] = useState(initial.strategy || getPreference('transferWrite') || 'append')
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
  const renamed = plan?.steps.filter((step) => step.source.tableName !== step.target.tableName) || []
  const [result, finish] = useState(null)
  const [recovery, setRecovery] = useState(initial.recovery || null)
  function reset() {
    setRecovery(null)
    renameSingle('')
    map(null)
    filter({})
    select([])
    rename({})
    preview(null)
    confirm(false)
    finish(null)
  }
  const pair = usePair(tools, single, reset)
  const { source, target } = pair
  const waiting = [loadingMessage(source, '源端'), loadingMessage(target, '目标端')].filter(Boolean).join('，')
  const [targetName, renameSingle] = useState(initial.targetName || '')
  const existing = targetName.trim()
    ? target.tables.find((t) => t.name === targetName.trim())
    : target.table || target.tables.find((t) => t.name === source.tableName)
  const mapping = custom ?? defaultMap(source.table, existing)
  const config = {
    ...pair.config,
    scope,
    selected,
    renames,
    targetName,
    content,
    strategy,
    batchSize,
    timeout,
    onError,
    indexes,
    foreignKeys,
    condition,
    custom
  }
  const job = useJob(tools, config, cancel)
  const picked = source.tables.filter((t) => scope === 'all' || selected.includes(t.name))
  const pairs = single
    ? [
        {
          source: source.tableName,
          target: targetName.trim() || target.tableName || source.tableName,
          mapping: mapping.filter((r) => r.target),
          filter: filterOf(condition)
        }
      ]
    : picked.map((t) => ({ source: t.name, target: renames[t.name] || t.name }))
  const sourceNames = new Set(pairs.map((p) => p.source).filter(Boolean))
  const conflict = pair.sameDatabase && pairs.some((p) => sourceNames.has(p.target))
  const replacing = content !== 'structure' && strategy === 'replace'
  async function prepare() {
    if (loading || waiting || job.busy) return
    job.reset()
    confirmNames(false)
    confirm(false)
    try {
      const input = {
        ...pair.config,
        mode: 'transfer',
        pairs,
        content,
        strategy: content === 'structure' ? 'append' : strategy,
        indexes,
        foreignKeys,
        batchSize: Number(batchSize),
        timeout: Number(timeout),
        onError
      }
      const res = await start(input)
      if (res) preview({ ...input, steps: res.steps, planId: res.planId })
    } catch (e) {
      job.setError(e.message)
    }
  }
  async function execute() {
    if (renamed.length && !namesConfirmed) return
    const { planId, batchSize, timeout, onError } = plan
    await job.submit('transfer', { planId, batchSize, timeout, onError, acknowledged: confirmed }, async (res) => {
      if (res.reconfigure && res.remaining?.length) back(res)
      else {
        setRecovery(null)
        finish(res)
      }
      await useConnectionStore
        .getState()
        .actions.refreshDatabase(plan.target.connectionId, plan.target.databaseName)
    })
  }
  function back(retry = null) {
    if (retry) {
      setRecovery(retry)
      setSearch('')
      if (!single) {
        setScope('multi')
        select(retry.remaining)
      }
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
  return (
    <div className="wb-page wb-transfer">
      <header className="wb-line">
        <h2>数据传输</h2>
        {['配置对象', '预览计划', job.busy ? '执行传输' : '执行结果'].map((s, i) => (
          <span
            key={s}
            className={'wb-step ' + ((result || job.busy ? 2 : plan || loading ? 1 : 0) === i ? 'current' : '')}
          >
            {i + 1}　{s}
          </span>
        ))}
      </header>
      <ToolProgress
        job={job}
        pending={checking}
        onCancelPreview={checking ? cancel : undefined}
        label={checking ? '预览计划' : undefined}
        waiting={waiting}
        unit={checking ? 'tables' : 'rows'}
      />
      {!plan ? (
        <fieldset className="wb-stack" disabled={loading || job.busy}>
          {recovery && (
            <div className="wb-panel wb-stack" role="status">
              <strong>已排除 {recovery.committed.length} 张已提交表，待处理 {recovery.remaining.length} 张。</strong>
              <span>{recovery.errors?.[0] || recovery.message}</span>
              <span>请核对目标表名和写入方式，再重新预览。目标表已存在时，请先确认表结构及已有数据。</span>
            </div>
          )}
          <div className="wb-line">
            {Object.entries({ single: '单表', multi: '多表', all: '整库 / 模式' }).map(([k, v]) => (
              <button
                key={k}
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
              value={content}
              onChange={(e) => {
                setContent(e.target.value)
                renameSingle('')
                map(null)
              }}
            >
              <option value="both">结构和数据</option>
              <option value="data">仅数据</option>
              <option value="structure">仅结构</option>
            </select>
            {content !== 'structure' && (
              <select aria-label="写入方式" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                <option value="append">追加数据</option>
                <option value="replace">清空后写入</option>
                <option value="update">仅更新匹配主键</option>
                <option value="upsert">插入或更新</option>
              </select>
            )}
            <button
              className="wb-end wb-primary"
              disabled={
                !!waiting ||
                !pair.ready ||
                !pairs.length ||
                conflict ||
                batchSize < 1 ||
                batchSize > 10000 ||
                timeout < 0
              }
              onClick={prepare}
            >
              {loading ? '正在预检查…' : '预览计划'}
              <ArrowRight />
            </button>
          </div>
          <Endpoints pair={pair} table={single} match disabled={loading} />
          {single && source.table && target.ready && !target.tableName && content !== 'data' && (
            <div className="wb-line">
              <label>
                目标表名{' '}
                <input
                  value={targetName}
                  onChange={(e) => {
                    renameSingle(e.target.value)
                    map(null)
                  }}
                  placeholder={source.tableName}
                />
              </label>
              <small>{existing ? '写入已有表' : '将创建新表'} · 留空时与源表同名</small>
            </div>
          )}
          <ToolError>{conflict && '不能把选中的源表作为目标表'}</ToolError>
          {pair.ready && single && content !== 'structure' && (
            <>
              <Condition value={condition} change={filter} columns={source.table?.columns} />
              <Mapping
                rows={mapping}
                set={map}
                columns={(existing ?? source.table)?.columns}
                locked={!existing}
              />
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
                            value={scope === 'all' || selected.includes(t.name)}
                            set={(on) =>
                              select(on ? [...selected, t.name] : selected.filter((n) => n !== t.name))
                            }
                          >
                            {t.name}
                          </Check>
                        </td>
                        <td>
                          <input
                            value={renames[t.name] ?? t.name}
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
                <small>已有目标表保持原结构。跨引擎时请检查目标类型、自增与默认值。</small>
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
              <select aria-label="传输失败时" value={onError} onChange={(e) => errors(e.target.value)}>
                <option value="pause">出错后等待处理</option>
                <option value="stop">出错后停止</option>
                <option value="skip">跳过失败表</option>
              </select>
            </div>
          </div>
        </fieldset>
      ) : (
        <>
          <div className="wb-panel wb-stack">
            <strong>
              {locationName(source)}　→　{locationName(target)}
            </strong>
            <span>
              已检查 {plan.steps.length} 张表的结构。按预览计划逐表提交，已完成的表不会随下一张表失败而回滚。MySQL
              建表单独生效。
            </span>
            {renamed.length > 0 && (
              <div className="wb-stack">
                <strong data-tone="danger">有 {renamed.length} 张目标表与源表名称不同</strong>
                <pre className="wb-scroll" style={{ maxHeight: 120 }}>
                  {renamed.map((step) => step.source.tableName + ' → ' + step.target.tableName).join('\n')}
                </pre>
                {!result && (
                  <Check value={namesConfirmed} set={confirmNames} disabled={job.busy}>
                    确认使用以上不同的目标表名
                  </Check>
                )}
              </div>
            )}
            {replacing && (
              <strong data-tone="danger">
                清空后写入会删除目标表的全部已有数据，包括源端筛选范围以外的记录。
              </strong>
            )}
            <div className="wb-scroll wb-plan">
              {plan.steps.map((step) => (
                <details key={step.source.tableName} open={plan.steps.length === 1}>
                  <summary>
                    {step.source.tableName} → {step.target.tableName}　{step.exists ? '已有表' : '新建表'} ·{' '}
                    {content === 'structure'
                      ? '仅结构'
                      : { append: '追加', replace: '清空后写入', update: '更新', upsert: '插入或更新' }[
                          strategy
                        ]}
                    {step.conversion ? ' · 跨引擎建表，会移除默认值和自增属性' : ''}
                    {result?.committed?.includes(step.target.tableName) ? ' · 已提交' : ''}
                  </summary>
                  {!!step.generatedColumns?.length && (
                    <p>生成列由目标库自动计算，不直接写入。涉及字段为 {step.generatedColumns.join('、')}</p>
                  )}
                  <pre>
                    {[
                      ...step.ddl,
                      content !== 'structure' ? step.sql : '',
                      step.mapping.map((m) => m.source + ' → ' + m.target).join('，')
                    ].join('\n')}
                  </pre>
                </details>
              ))}
            </div>
            {result?.errors?.map((e) => (
              <ToolError key={e}>{e}</ToolError>
            ))}
            <div className="wb-line">
              {(!result || result.success || !result.remaining?.length) && (
                <button disabled={job.busy} onClick={() => back()}>
                  <ArrowLeft />
                  返回配置
                </button>
              )}
              {result ? (
                !result.success && !!result.remaining?.length && (
                  <button className="wb-primary" disabled={job.busy} onClick={() => back(result)}>
                    修改配置后继续（{result.remaining.length} 张未提交）
                  </button>
                )
              ) : (
                <>
                  <Check value={confirmed} set={confirm} disabled={job.busy}>
                    我已核对目标和写入范围
                  </Check>
                  <button
                    className={replacing ? 'wb-danger' : 'wb-primary'}
                    disabled={job.busy || !confirmed || (renamed.length > 0 && !namesConfirmed)}
                    onClick={execute}
                  >
                    <Play />
                    {job.busy ? '传输中…' : '开始传输'}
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
