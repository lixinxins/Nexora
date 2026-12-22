import { useExportDialog } from '../ExportFileResult'
import ToolProgress, { loadingMessage } from './ToolProgress'
import { useEffect, useRef, useState } from 'react'
import { GitDiff, DownloadSimple, Play } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { Endpoints, usePair, defaultMap, Mapping, Check, Condition, filterOf } from './fields'
import { usePlanPreview } from './usePlanPreview'
import { useJob, locationName } from './jobs'
import { ToolSearch, ToolEmpty } from './ToolControls'
import { JobBar } from './TaskCenter'
import { schemaRows } from './schema-compare'
const names = {
  '': '全部',
  diff: '仅差异',
  source: '仅源端',
  target: '仅目标端',
  changed: '不同',
  same: '一致',
  unknown: '待核对'
}
const render = (v) =>
  v === null ? 'NULL' : v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)
const pageSize = 100

export default function Compare(tools) {
  const data = tools.mode === 'data'
  const initial = tools.config
  const [opts, setOpts] = useState(initial.options || {})
  const [mapping, map] = useState(initial.mapping || null)
  const [filters, setFilters] = useState(initial.filters || {})
  const [result, setResult] = useState(null)
  const [selected, choose] = useState([])
  const [status, filter] = useState('diff')
  const [search, setSearch] = useState('')
  const [page, go] = useState(0)
  const [record, inspect] = useState(null)
  const [loaded, load] = useState(null)
  const [plan, preview] = useState(null)
  const [confirmed, agree] = useState(false)
  const [pending, wait] = useState(null)
  const [paging, setPaging] = useState(false)
  const token = useRef()
  const pair = usePair(tools, data, () => {
    map(null)
    setFilters({})
    reset()
  })
  const { source, target } = pair
  const rows = mapping ?? defaultMap(source.table, target.table)
  const included = rows.filter((r) => r.target)
  const config = { ...pair.config, mapping, filters, options: opts }
  const { progress: checking, start, cancel } = usePlanPreview(tools)
  const { showExportResult, exportDialog } = useExportDialog(tools.active)
  const job = useJob(tools, config, cancel)
  const lock = job.busy || !!pending || !!checking
  const loading = [loadingMessage(source, '源端'), loadingMessage(target, '目标端')].filter(Boolean).join('，')
  function reset() {
    release()
    setResult(null)
    choose([])
    preview(null)
    agree(false)
    inspect(null)
    load(null)
    go(0)
    job.reset()
  }
  function release() {
    if (token.current) backend.tools.results({ op: 'close', token: token.current }).catch(() => {})
    token.current = null
  }
  useEffect(() => () => release(), [])
  async function run() {
    reset()
    const input = { ...pair.config, ...opts, mapping: included }
    for (const k of ['source', 'target']) input[k].filter = filterOf(filters[k])
    await job.submit(tools.mode, input, (res) => {
      if (!res.success) return
      if (res.token) token.current = res.token
      setResult(data ? res : { ...res, items: schemaRows(res.source, res.target) })
    })
  }
  useEffect(() => {
    if (!result || !data) {
      setPaging(false)
      return
    }
    setPaging(true)
    let live = true
    load(null)
    const timer = setTimeout(
      () => {
        backend.tools
          .results({ op: 'page', token: result.token, offset: page * pageSize, status, search })
          .then((res) => {
            if (live) load(res)
          })
          .catch((e) => {
            if (live) job.setError(e.message)
          })
          .finally(() => {
            if (live) setPaging(false)
          })
      },
      search ? 200 : 0
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [result, page, status, search, data])
  const filtered =
    result?.items?.filter(
      (r) =>
        (!status || (status === 'diff' ? r.status !== 'same' : r.status === status)) &&
        (r.kind + r.name + r.source + r.target).toLowerCase().includes(search.toLowerCase())
    ) || []
  const visible = data ? loaded?.rows || [] : filtered.slice(page * pageSize, (page + 1) * pageSize)
  const total = data ? loaded?.total || 0 : filtered.length
  const selectable = (r) =>
    !['same', 'unknown'].includes(r.status) &&
    (data || (!!r.table && result.source.tables.some((t) => t.tableName === r.table)))
  const keyOf = (r) => (data ? r.key : r.table)
  function change(next) {
    choose([...new Set(next)])
    preview(null)
    agree(false)
  }
  async function generate() {
    if (lock) return
    preview(null)
    job.setError('')
    agree(false)
    try {
      const payload = data
        ? { op: 'plan', keys: selected, token: result.token }
        : {
            mode: 'schema',
            ...pair.config,
            tables: selected.map((name) => ({
              name,
              source: result.source.tables.find((t) => t.tableName === name)?.stamp,
              target: result.target.tables.find((t) => t.tableName === name)?.stamp
            }))
          }
      const plan = await start(payload)
      if (plan) preview({ ...plan, payload })
    } catch (e) {
      job.setError(e.message)
    }
  }
  async function apply() {
    const { mode, ...rest } = plan.payload
    await job.submit(
      data ? 'dataSync' : 'schemaSync',
      { ...rest, planId: plan.planId, acknowledged: confirmed },
      async (res) => {
        preview(null)
        agree(false)
        choose([])
        if (res.success || res.partial) {
          release()
          setResult(null)
          load(null)
        }
        await useConnectionStore.getState().actions.refreshDatabase(+target.connectionId, target.databaseName)
      }
    )
  }
  async function download() {
    wait({ message: '导出对比结果' })
    job.setError('')
    let active = true
    try {
      const res = data
        ? await backend.tools.results({ op: 'export', status, search, token: result.token }, (event) => {
            if (active) wait(event)
          })
        : await backend.saveTextFile({
            defaultFileName: '结构对比.json',
            content: JSON.stringify(filtered, null, 2)
          })
      if (!res.success && !res.canceled) throw Error(res.message)
      showExportResult(res)
    } catch (e) {
      job.setError(e.message)
    } finally {
      active = false
      wait(null)
    }
  }
  const option = (key, value) => setOpts({ ...opts, [key]: value })
  const same = pair.sameDatabase && (!data || (!!target.table && source.tableName === target.tableName))
  const ready = pair.ready && !same && (!data || (target.table && included.some((r) => r.key)))
  const controls = (
    <button className="wb-primary" disabled={lock || !!loading || !ready} onClick={run}>
      <GitDiff />
      {result ? '重新对比' : '开始对比'}
    </button>
  )
  return (
    <div className="wb-page">
      <header className="wb-line">
        <h2>{data ? '数据' : '结构'}对比与同步</h2>
        {result && (
          <>
            <button disabled={lock} onClick={reset}>
              修改配置
            </button>
            <span className="wb-muted">
              {locationName(source)} → {locationName(target)}
            </span>
          </>
        )}
        <div className="wb-end" />
        {controls}
      </header>
      <ToolProgress
        job={job}
        pending={checking || pending}
        onCancelPreview={checking ? cancel : undefined}
        waiting={loading || (paging && '加载对比结果 · 第 ' + (page + 1) + ' 页')}
        unit={data ? 'rows' : 'tables'}
      />
      {!result ? (
        <fieldset className="wb-stack" disabled={lock}>
          <Endpoints pair={pair} table={data} disabled={lock} />
          {same && <span data-tone="danger">请选择不同的源和目标</span>}
          {data && source.table && target.table && (
            <>
              <div className="wb-line">
                <strong>字段映射</strong>
                <small>勾选多个字段组成唯一键。写回时须包含目标的完整主键。</small>
                <button onClick={() => map(null)}>自动匹配</button>
              </div>
              <Mapping compare columns={target.table.columns} rows={rows} set={map} />
              <div className="wb-panel wb-stack">
                {['source', 'target'].map((k) => (
                  <Condition
                    key={k}
                    title={k === 'source' ? '源端筛选' : '目标筛选'}
                    value={filters[k]}
                    change={(v) => setFilters({ ...filters, [k]: v })}
                    columns={pair[k].table.columns}
                  />
                ))}
                <div className="wb-line">
                  {Object.entries({
                    ignoreCase: '忽略大小写',
                    nullEmpty: '空串与 NULL 等同',
                    dateOnly: '仅比较日期'
                  }).map(([k, label]) => (
                    <Check key={k} value={opts[k]} set={(v) => option(k, v)}>
                      {label}
                    </Check>
                  ))}
                  <label>
                    数值容差
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={opts.tolerance ?? 0}
                      onChange={(e) => option('tolerance', Math.max(0, +e.target.value))}
                    />
                  </label>
                </div>
              </div>
            </>
          )}
          {!data && (
            <ToolEmpty
              icon={GitDiff}
              title="比较两个库或模式"
              hint="检查表、字段顺序、默认值、索引、外键、视图、存储过程、触发器和函数。"
            />
          )}
        </fieldset>
      ) : (
        <>
          <div className="wb-line">
            <select
              value={status}
              onChange={(e) => {
                filter(e.target.value)
                go(0)
                inspect(null)
              }}
            >
              {Object.entries(names)
                .filter(([k]) => !data || k !== 'unknown')
                .map(([k, v]) => (
                  <option key={k} value={k}>
                    {v} {result.counts?.[k] ?? ''}
                  </option>
                ))}
            </select>
            <ToolSearch
              value={search}
              onChange={(v) => {
                go(0)
                setSearch(v)
                inspect(null)
              }}
              placeholder="搜索对比结果"
            />
            <span>共 {total} 项</span>
            <button disabled={lock} onClick={download}>
              <DownloadSimple />
              导出报告
            </button>
            <button
              className="wb-end"
              disabled={lock}
              onClick={() =>
                change([
                  ...selected,
                  ...visible.filter((r) => selectable(r) && r.status !== 'target').map(keyOf)
                ])
              }
            >
              选本页非删除项
            </button>
            <button onClick={() => change([])} disabled={lock}>
              清空
            </button>
            <button className="wb-primary" disabled={!selected.length || lock} onClick={generate}>
              预览同步 {selected.length} {data ? '条' : '张表'}
            </button>
          </div>
          {!data && (
            <small>
              按整张表同步，勾选任意差异将选择该表全部变更。仅目标端存在的表、非表对象及复杂约束请手动审核。
            </small>
          )}
          {data && (filters.source?.column || filters.target?.column) && (
            <small data-tone="danger">
              当前结果只比较筛选范围。仅目标端存在的记录可能是源端筛选条件排除的数据，请逐条核对后再选择删除。
            </small>
          )}
          <div className="wb-scroll wb-fill">
            <table>
              <thead>
                <tr>
                  <th>同步</th>
                  <th>{data ? '键值' : '对象'}</th>
                  <th>源端</th>
                  <th>目标端</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.key} onClick={() => inspect(r === record ? null : r)} data-selected={r === record}>
                    <td>
                      <input
                        aria-label="选择同步"
                        type="checkbox"
                        disabled={lock || !selectable(r)}
                        checked={selectable(r) && selected.includes(keyOf(r))}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          change(
                            e.target.checked ? [...selected, keyOf(r)] : selected.filter((k) => k !== keyOf(r))
                          )
                        }
                      />
                    </td>
                    <td>{data ? r.key : r.kind + ' · ' + r.name}</td>
                    <td>{render(r.source)}</td>
                    <td>{render(r.target)}</td>
                    <td data-tone={r.status}>{names[r.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!visible.length && (
              <p>{paging ? '正在读取…' : data && !loaded ? '结果读取失败' : '没有匹配的差异'}</p>
            )}
          </div>
          <div className="wb-line">
            <button
              disabled={!page}
              onClick={() => {
                inspect(null)
                go(page - 1)
              }}
            >
              上一页
            </button>
            {page + 1} / {Math.max(1, Math.ceil(total / 100))}
            <button
              disabled={(page + 1) * 100 >= total}
              onClick={() => {
                inspect(null)
                go(page + 1)
              }}
            >
              下一页
            </button>
            <small>选择记录查看完整差异</small>
          </div>
          {record && !plan && (
            <div className="wb-scroll wb-details">
              {data ? (
                <table>
                  <tbody>
                    {included.map((m, n) => (
                      <tr
                        key={m.source}
                        data-selected={
                          JSON.stringify(record.source?.[n]) !== JSON.stringify(record.target?.[n])
                        }
                      >
                        <td>
                          {m.source} → {m.target}
                        </td>
                        <td>{render(record.source?.[n])}</td>
                        <td>{render(record.target?.[n])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="wb-split">
                  <pre>{record.source || '源端不存在'}</pre>
                  <pre>{record.target || '目标端不存在'}</pre>
                </div>
              )}
            </div>
          )}
          {plan && (
            <section className="wb-panel wb-stack">
              <strong data-tone="danger">
                写入目标 · {locationName(target)}　
                {data ? '仅目标端存在的选中记录将被删除。' : '逐表生效，缩短字段或重建表可能丢失数据。'}
              </strong>
              <pre className="wb-details">{plan.sql}</pre>
              <div className="wb-line">
                <Check value={confirmed} set={agree}>
                  我已核对 SQL 和目标
                </Check>
                <button disabled={lock} onClick={() => preview(null)}>
                  取消
                </button>
                <button
                  onClick={() =>
                    useQueryTabsStore.getState().addQueryTab({
                      connectionId: +target.connectionId,
                      connectionName: target.label,
                      databaseName: target.databaseName,
                      schemaName: target.schemaName,
                      initialSql: plan.sql,
                      autoRun: false,
                      title: '同步 SQL'
                    })
                  }
                >
                  在编辑器打开
                </button>
                <button className="wb-danger" onClick={apply} disabled={!confirmed || lock}>
                  <Play />
                  执行同步
                </button>
              </div>
            </section>
          )}
        </>
      )}
      {exportDialog}
      <JobBar job={job} />
    </div>
  )
}
