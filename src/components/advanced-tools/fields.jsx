import { useToolDatabase, DatabaseFields } from './ToolControls'
import { locationOf } from './jobs'

export function usePair(tools, table, reset) {
  const source = useToolDatabase(tools, {
    initial: tools.initialSource, withTables: true, onChange: (field) => reset?.('source', field)
  })
  const target = useToolDatabase(tools, {
    initial: tools.config.target, withTables: true, onChange: (field) => reset?.('target', field)
  })
  const ready = source.ready && target.ready && (!table || !!source.table)
  const sameDatabase =
    ready &&
    source.connectionId === target.connectionId &&
    source.databaseName === target.databaseName &&
    source.schemaName === target.schemaName
  return {
    source,
    target,
    sameDatabase,
    ready,
    config: { source: locationOf(source), target: locationOf(target) }
  }
}
export function Endpoints({ pair, table, match = false, disabled }) {
  return (
    <fieldset className="wb-panel wb-dbs" disabled={disabled}>
      {['source', 'target'].map((side) => (
        <div className="wb-line" key={side}>
          <strong className={'wb-' + side}>{side === 'source' ? '源端' : '目标端'}</strong>
          <DatabaseFields
            db={pair[side]}
            side={side}
            disabled={disabled}
            withTable={table}
            matchByName={side === 'target' && match}
          />
          {pair[side].environment === 'production' && <strong data-tone="danger">生产环境</strong>}
        </div>
      ))}
    </fieldset>
  )
}
export function defaultMap(source, target) {
  const match = target?.columns ?? source?.columns ?? []
  return (source?.columns || [])
    .filter((c) => !c.generated)
    .map((c) => ({
      source: c.name,
      target: match.some((t) => t.name === c.name && !t.generated) ? c.name : '',
      key: !!(c.primary || c.primaryKey || c.isPrimaryKey)
    }))
}
export function Mapping({ rows, set, columns, compare, locked }) {
  const change = (n, patch) => set(rows.map((r, j) => (n === j ? { ...r, ...patch } : r)))
  return (
    <div className="wb-scroll wb-map">
      <table>
        <thead>
          <tr>
            <th>源字段</th>
            <th>目标字段</th>
            <th>{compare ? '对比键' : '转换规则'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={r.source}>
              <td>{r.source}</td>
              <td>
                <select
                  aria-label={r.source + ' 映射'}
                  disabled={locked}
                  value={r.target}
                  onChange={(e) => change(n, { target: e.target.value })}
                >
                  <option value="">忽略此字段</option>
                  {columns
                    ?.filter((c) => !c.generated)
                    .map((c) => (
                      <option value={c.name} key={c.name}>
                        {c.name} · {c.type}
                      </option>
                    ))}
                </select>
              </td>
              <td>
                {compare ? (
                  <label>
                    <input
                      type="checkbox"
                      disabled={!r.target}
                      checked={!!r.key}
                      onChange={(e) => change(n, { key: e.target.checked })}
                    />{' '}
                    键
                  </label>
                ) : (
                  <select
                    aria-label={r.source + ' 转换规则'}
                    value={r.convert || ''}
                    onChange={(e) => change(n, { convert: e.target.value })}
                  >
                    <option value="">保留原值</option>
                    <option value="trim">去除两端空格</option>
                    <option value="null">空串转 NULL</option>
                    <option value="date">仅日期</option>
                    <option value="upper">转大写</option>
                    <option value="lower">转小写</option>
                  </select>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
export function Condition({ value = {}, change, columns = [], title = '筛选源数据' }) {
  return (
    <div className="wb-line">
      <span>{title}</span>
      <select value={value.column || ''} onChange={(e) => change({ ...value, column: e.target.value })}>
        <option value="">全部记录</option>
        {columns.map((c) => (
          <option key={c.name}>{c.name}</option>
        ))}
      </select>
      {value.column && (
        <>
          <select
            value={value.operator || 'equals'}
            onChange={(e) => change({ ...value, operator: e.target.value })}
          >
            <option value="equals">等于</option>
            <option value="notEquals">不等于</option>
            <option value="contains">包含</option>
            <option value="greaterThan">大于</option>
            <option value="lessThan">小于</option>
            <option value="greaterThanOrEqual">大于等于</option>
            <option value="lessThanOrEqual">小于等于</option>
            <option value="isNull">为空值</option>
            <option value="isNotNull">非空值</option>
          </select>
          {!['isNull', 'isNotNull'].includes(value.operator) && (
            <input
              placeholder="筛选值"
              value={value.value || ''}
              onChange={(e) => change({ ...value, value: e.target.value })}
            />
          )}
        </>
      )}
    </div>
  )
}
export function filterOf(value) {
  return value?.column ? { filters: [{ operator: 'equals', value: '', ...value }] } : null
}
export function Check({ value, set, children, disabled }) {
  return (
    <label>
      <input type="checkbox" disabled={disabled} checked={!!value} onChange={(e) => set(e.target.checked)} />
      {children}
    </label>
  )
}
