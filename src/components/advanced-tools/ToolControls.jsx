import { resolveToolDatabase } from './database-selection.js'
import { backend } from '@/services/backend'
import { useEffect, useState } from 'react'
import { CaretLeft, CaretRight, Database, MagnifyingGlass, WarningCircle } from '@phosphor-icons/react'
import SearchableSelect from '../SearchableSelect'
import { usePreference } from '../../stores/usePreferences'

const namedOptions = (items) => items.map(({ name }) => ({ label: name, value: name }))

// 切换上级时同步清掉下级值，保持各工具的表单位置不变。
export function useToolDatabase(tools, { initial, withTables = false, onChange } = {}) {
  const { loadDatabases, loadTables, connectionOptions } = tools
  const [selection, setSelection] = useState({
    connectionId: String(initial?.connectionId ?? ''),
    databaseName: initial?.databaseName ?? '',
    schemaName: initial?.schemaName || '',
    tableName: initial?.tableName ?? ''
  })
  const { connectionId, databaseName, tableName } = selection
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const resolved = resolveToolDatabase(tools, selection)
  const { databases, database, schemas, schemaName, tables } = resolved
  const entry = tables.find((t) => t.name === tableName)
  const [metadata, setMetadata] = useState(null)
  const table = entry && metadata?.entry === entry ? metadata.table : entry
  const loadingFields = !!(withTables && entry && !entry.columns?.length && metadata?.entry !== entry && !error)
  useEffect(() => {
    if (!withTables || !entry || entry.columns?.length) return
    let current = true
    backend.tables
      .getDefinition(Number(connectionId), databaseName, entry.name, schemaName)
      .then((res) => {
        if (!current) return
        if (!res.success) setError(res.message)
        else setMetadata({ entry, table: { ...entry, columns: res.columns } })
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
    return () => {
      current = false
    }
  }, [withTables, entry, connectionId, databaseName, schemaName, revision])
  const connection = connectionOptions.find((item) => item.value === connectionId)

  useEffect(() => {
    if (!connectionId) return
    let active = true
    setPending(true)
    setError('')
    const request =
      databaseName && (withTables || ['PostgreSQL', '人大金仓', 'SQL Server'].includes(connection?.engine))
        ? loadTables(Number(connectionId), databaseName)
        : loadDatabases(Number(connectionId))
    request
      .catch((err) => {
        if (active) setError(err.message || '打开连接失败')
      })
      .finally(() => {
        if (active) setPending(false)
      })
    return () => {
      active = false
    }
  }, [connectionId, databaseName, withTables, revision, loadDatabases, loadTables, connection?.engine])

  function select(field, value, reset = {}) {
    // 只比较用户操作的字段，联动清空的下级字段不参与判重。
    const current = field === 'schemaName' ? schemaName : selection[field]
    if (current === value) {
      if (error || (field === 'connectionId' && !databases.length) || (field === 'databaseName' && !database))
        setRevision((n) => n + 1)
      return
    }
    setError('')
    setSelection((previous) => ({ ...previous, [field]: value, ...reset }))
    onChange?.(field)
  }
  return {
    ...selection,
    connectionOptions,
    ...resolved,
    chooseSchema: (value) => select('schemaName', value, { tableName: '' }),
    table,
    pending,
    loadingFields,
    error,
    label: connection?.label ?? connectionId,
    environment: connection?.environment,
    engine: connection?.engine,
    ready: !!(connection && database && !pending && !error && (!schemas.length || schemaName != null)),
    retry: () => setRevision((n) => n + 1),
    chooseConnection: (value) =>
      select('connectionId', String(value), { databaseName: '', schemaName: '', tableName: '' }),
    chooseDatabase: (value) => select('databaseName', value, { schemaName: '', tableName: '' }),
    chooseTable: (value) => select('tableName', value)
  }
}

export function ToolSelect({ label, ...props }) {
  return (
    <div className="nx-tool-field">
      <span>{label}</span>
      <SearchableSelect portal label={label} {...props} />
    </div>
  )
}

export function DatabaseFields({ db, side, disabled, withTable, matchByName = false }) {
  const english = usePreference('language') === 'en-US'
  const source = side === 'source'
  const loadingDatabases = db.pending && !db.databaseName
  const loadingTables = db.pending && db.databaseName
  const options = withTable ? namedOptions(db.tables) : []
  if (matchByName) options.unshift({ value: '', label: english ? 'Same as source' : '与源表同名' })
  return (
    <>
      <ToolSelect
        label={side ? (source ? '源连接' : '目标连接') : '连接'}
        placeholder="选择连接"
        value={db.connectionId}
        options={db.connectionOptions}
        disabled={disabled}
        onChange={db.chooseConnection}
      />
      <ToolSelect
        label={side ? (source ? '源数据库' : '目标数据库') : '数据库'}
        placeholder={
          loadingDatabases
            ? '正在加载…'
            : db.connectionId && !db.databases.length
              ? '暂无可用数据库'
              : '选择数据库'
        }
        value={db.databaseName}
        options={namedOptions(db.databases)}
        disabled={disabled || !db.databases.length || loadingDatabases}
        onChange={db.chooseDatabase}
      />
      {!!db.schemas.length && (
        <ToolSelect
          label="模式"
          placeholder="选择模式"
          value={db.schemaName ?? ''}
          options={namedOptions(db.schemas)}
          disabled={disabled || db.pending}
          onChange={db.chooseSchema}
        />
      )}
      {withTable && (
        <ToolSelect
          label={!side ? '数据表' : source ? '源数据表' : '目标数据表'}
          placeholder={
            loadingTables ? '正在加载…' : db.ready && !db.tables.length ? '暂无数据表' : '选择数据表'
          }
          value={db.tableName}
          options={options}
          disabled={disabled || !db.ready || !options.length}
          onChange={db.chooseTable}
        />
      )}
      {db.error && (
        <div role="alert" className="nx-tool-field-error">
          {db.error}
          <button type="button" onClick={db.retry}>
            重试
          </button>
        </div>
      )}
    </>
  )
}

export function DatabaseTitle({ side }) {
  return (
    <strong className="nx-db-title" data-side={side}>
      <Database weight="duotone" />
      {side === 'source' ? '源数据' : '目标数据'}
    </strong>
  )
}

export function ToolEmpty({ icon: Icon, title, hint }) {
  return (
    <div className="nx-tool-empty" role="status">
      <Icon weight="duotone" />
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </div>
  )
}

export function ToolError({ children }) {
  return children ? (
    <div role="alert" className="nx-tool-error">
      <WarningCircle />
      {children}
    </div>
  ) : null
}

export function ToolSearch({ value, onChange, placeholder }) {
  return (
    <label className="nx-tool-search">
      <MagnifyingGlass />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

// 大结果集只渲染当前页，搜索和差异统计仍覆盖所有记录。
const PAGE_SIZE = 100
export function ToolTable({ headers, rows, renderRow }) {
  const [requested, setPage] = useState(0)
  const total = Math.ceil(rows.length / PAGE_SIZE)
  const page = Math.min(requested, Math.max(0, total - 1))
  const start = page * PAGE_SIZE
  return (
    <>
      <div className="nx-tool-table" key={page}>
        <table>
          <thead>
            <tr>{headers}</tr>
          </thead>
          <tbody>{rows.slice(start, start + PAGE_SIZE).map(renderRow)}</tbody>
        </table>
      </div>
      {total > 1 && (
        <footer className="nx-tool-pages">
          <button type="button" aria-label="上一页" disabled={!page} onClick={() => setPage(page - 1)}>
            <CaretLeft />
          </button>
          <span>
            {page + 1} / {total}
          </span>
          <button
            type="button"
            aria-label="下一页"
            disabled={page + 1 >= total}
            onClick={() => setPage(page + 1)}
          >
            <CaretRight />
          </button>
        </footer>
      )}
    </>
  )
}
