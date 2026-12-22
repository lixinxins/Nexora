import { usePreference } from '../../stores/usePreferences'
import { Fragment, useMemo, useState } from 'react'
import { ArrowsLeftRight, CaretRight, GitDiff } from '@phosphor-icons/react'
import {
  DatabaseFields,
  DatabaseTitle,
  ToolEmpty,
  ToolError,
  ToolSearch,
  ToolTable,
  ToolSelect,
  useToolDatabase
} from './ToolControls'
import { labelStatus } from './types'

export default function ComparisonView({ tools, compare }) {
  const data = tools.mode === 'data'
  const limit = usePreference('compareLimit')
  const Icon = data ? ArrowsLeftRight : GitDiff
  const [rows, setRows] = useState(null)
  const [keyColumn, setKeyColumn] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const source = useToolDatabase(tools, { withTables: data, onChange: reset, initial: tools.initialSource })
  const target = useToolDatabase(tools, { withTables: data, onChange: reset })
  const common = (source.table?.columns ?? []).filter((column) =>
    target.table?.columns?.some((item) => item.name === column.name)
  )
  const columns = common.map((column) => ({ value: column.name, label: column.name }))
  const ready = source.ready && target.ready && (!data || common.some((column) => column.name === keyColumn))
  const noKey = data && source.table && target.table && !common.length

  function reset() {
    setRows(null)
    setError('')
    setKeyColumn('')
  }

  async function run() {
    if (!ready || busy) return
    setRows(null)
    setError('')
    setBusy(true)
    try {
      setRows(await compare(source, target, keyColumn, tools.loadTables))
    } catch (err) {
      setError(err.message || (data ? '数据对比失败' : '结构对比失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="nx-tool-page">
      <section className="nx-tool-panel nx-compare-config">
        {['source', 'target'].map((side) => (
          <div className="nx-compare-row" key={side}>
            <DatabaseTitle side={side} />
            <DatabaseFields
              side={side}
              db={side === 'source' ? source : target}
              withTable={data}
              disabled={busy}
            />
          </div>
        ))}
        <footer className="nx-tool-actions">
          {data && (
            <ToolSelect
              label="对比键"
              value={keyColumn}
              options={columns}
              placeholder="请选择主键或唯一字段"
              onChange={(value) => {
                reset()
                setKeyColumn(value)
              }}
              disabled={!common.length || busy}
            />
          )}
          <small>
            {data ? `按两张表的同名字段匹配，每张表最多读取 ${limit} 行` : '对比表、字段定义和索引名称'}
          </small>
          <button type="button" className="nx-tool-primary" onClick={run} disabled={!ready || busy}>
            <Icon />
            {busy ? '正在对比…' : data ? '开始数据对比' : '开始结构对比'}
          </button>
        </footer>
      </section>
      <ToolError>{error || (noKey && '两张表没有可用的同名字段')}</ToolError>
      {rows ? (
        <ComparisonResults data={data} rows={rows} />
      ) : (
        !error &&
        !noKey && (
          <ToolEmpty
            icon={Icon}
            title={busy ? '正在对比…' : '等待开始对比'}
            hint={busy ? '' : data ? '选择两张表和对比键后查看记录差异' : '选择源数据库和目标数据库后查看结构差异'}
          />
        )
      )}
    </div>
  )
}

const tones = { added: 'success', removed: 'danger', changed: 'warning', same: 'muted' }

function ComparisonResults({ rows, data }) {
  const [differencesOnly, setDifferencesOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState(null)
  const count = useMemo(() => rows.filter((row) => row.status !== 'same').length, [rows])
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return rows.filter(
      (row) =>
        (!differencesOnly || row.status !== 'same') &&
        (!query || [row.object, row.source, row.target].some((value) => value.toLowerCase().includes(query)))
    )
  }, [rows, differencesOnly, search])

  return (
    <section className="nx-tool-panel nx-tool-results">
      <header>
        <strong>对比结果</strong>
        <div className="nx-tool-switch" role="group" aria-label="对比结果">
          <button type="button" aria-pressed={!differencesOnly} onClick={() => setDifferencesOnly(false)}>
            全部 {rows.length}
          </button>
          <button type="button" aria-pressed={differencesOnly} onClick={() => setDifferencesOnly(true)}>
            仅差异 {count}
          </button>
        </div>
        <span>一致 {rows.length - count}</span>
        <ToolSearch value={search} onChange={setSearch} placeholder="搜索对比结果" />
      </header>
      {filtered.length ? (
        <ToolTable
          key={JSON.stringify([differencesOnly, search])}
          rows={filtered}
          headers={
            <>
              <th>{data ? '键值' : '对象'}</th>
              <th>源</th>
              <th>目标</th>
              <th className="nx-status-column">状态</th>
            </>
          }
          renderRow={(row) => {
            const open = row === expanded
            return (
              <Fragment key={row.object}>
                <tr>
                  <td title={row.object}>
                    <button
                      type="button"
                      className="nx-tool-expand"
                      aria-expanded={open}
                      onClick={() => setExpanded(open ? null : row)}
                    >
                      <CaretRight />
                      <span>{row.object}</span>
                    </button>
                  </td>
                  <td title={row.source}>{row.source}</td>
                  <td title={row.target}>{row.target}</td>
                  <td>
                    <span className="nx-tool-tag" data-tone={tones[row.status]}>
                      {labelStatus[row.status]}
                    </span>
                  </td>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={4}>
                      <div className="nx-compare-detail">
                        <div>
                          <strong>源</strong>
                          <pre>{formatValue(row.source, data)}</pre>
                        </div>
                        <div>
                          <strong>目标</strong>
                          <pre>{formatValue(row.target, data)}</pre>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          }}
        />
      ) : (
        <ToolEmpty
          icon={GitDiff}
          title={!rows.length ? '没有可对比的内容' : differencesOnly && !count ? '未发现差异' : '没有匹配项'}
        />
      )}
    </section>
  )
}

function formatValue(value, data) {
  return data && value.startsWith('{') ? JSON.stringify(JSON.parse(value), null, 2) : value
}
