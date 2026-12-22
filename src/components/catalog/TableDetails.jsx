import { useEffect, useRef, useState } from 'react'
import { X, Copy } from '@phosphor-icons/react'
import { backend, isMock } from '@/services/backend'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useToast } from '../../contexts/ToastContext'
import { labelFor, formatValue, sizeKeys, formatBytes } from './model'
import { startResize } from './useCatalog'

const usage = ['seqScan','idxScan','inserted','updatedRows','deleted','live','dead']
const names = { overview: '概览', fields: '字段', indexes: '索引', relations: '关系', sql: 'DDL', usage: '使用统计' }
function Sql({ source }) {
  const parts = source.split(/("(?:[^"]|"")*"|'(?:[^']|'')*'|\x60(?:[^\x60]|\x60\x60)*\x60|\b(?:CREATE|TABLE|PRIMARY|KEY|NOT|NULL|UNIQUE|REFERENCES|FOREIGN|CONSTRAINT|DEFAULT|INDEX|ON|ALTER|ADD|USING|INT|TEXT|VARCHAR)\b)/gi)
  return <pre translate="no">{parts.map((part,i) => i % 2 ? <b key={i} className={/^["'\x60]/.test(part) ? 'literal' : ''}>{part}</b> : part)}</pre>
}

export default function TableDetails({ row, catalog, connection, close, diagram, attributes }) {
  const { target, native, meta, keys } = catalog
  const { showToast } = useToast()
  const [width, setWidth] = useState(392)
  const [tab, setTab] = useState('overview')
  const [details, setDetails] = useState({})
  const [counting, setCounting] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [error, setError] = useState('')
  const driver = connection.queryDriver
  const tableName = row.name
  const hasDdl = ['DuckDB','ClickHouse'].includes(connection.engine)
  const load = native || (hasDdl && tab === 'sql') || (!driver && ['sql','indexes','relations'].includes(tab))
  useEffect(() => {
    if (!load || details.loaded) return
    let active = true
    const request = (native || hasDdl) && isMock ? Promise.resolve({success:false, message:'模拟库未提供此项元数据'}) : native || hasDdl ? backend.tables.statistics({ ...target, tableName })
      : backend.tables.getDesign(target.connectionId, target.databaseName, tableName, target.schemaName)
    request.then(res => {
      if (active) setDetails({ ...res, loaded: true, error: res.success ? '' : res.message })
    }).catch(e => { if (active) setDetails({ loaded: true, error: e.message }) })
    return () => { active = false }
  }, [load, details.loaded, target, tableName, native, hasDdl])
  async function count() {
    setCounting(true)
    setError('')
    try {
      const result = await backend.tables.countPage({ ...target, tableName, offset: 0, limit: 1, sort: [] })
      if (!mounted.current) return
      if (!result.success || result.total == null || !Number.isFinite(Number(result.total)))
        throw Error(result.message || '无法确定精确行数')
      catalog.setExact(prev => new Map(prev).set(tableName, Number(result.total)))
    } catch (e) {
      if (mounted.current) setError(e.message)
    } finally {
      if (mounted.current) setCounting(false)
    }
  }
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); showToast('success','已复制') }
    catch { showToast('error','无法写入剪贴板') }
  }
  const indexStats = new Map(meta.indexStats?.filter(i => i.table === tableName).map(i => [i.name,i]))
  const design = details.design
  const source = details.source || row.ddl
  const stats = native ? details.stats?.[0] || {} : row
  const tabs = ['overview', ...(!native ? ['fields'] : []), ...(!driver && !native ? ['indexes','relations','sql'] : hasDdl ? ['sql'] : []),
    ...(['PostgreSQL','人大金仓'].includes(connection.engine) ? ['usage'] : [])]
  const fields = tab === 'usage' ? usage : native ? Object.keys(stats).filter(k => k !== 'name') :
    [...keys].filter(k => k !== 'name')
  return (
    <aside className="cat-details" style={{ width }}>
      <span className="cat-resize" onPointerDown={e => startResize(e,width,setWidth,310,820,-1)} />
      <header><strong translate="no">{row.name}</strong>
        <button title="复制名称" onClick={() => copy(row.name)}><Copy /></button>
        <button aria-label="关闭详情" onClick={close}><X /></button>
      </header>
      <nav>{tabs.map(key => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{names[key]}</button>)}</nav>
      <div className="cat-details-body">
        {load && !details.loaded && <progress aria-label="加载详情" />}
        {load && details.error && <p className="cat-warning">{details.error}</p>}
        {['overview','usage'].includes(tab) && <>
          <dl>{fields.map(key => <div key={key}><dt>{key === 'rows' && native ? '文档数' : labelFor(key)}</dt>
            <dd>{key === 'primary' && stats[key] === '' ? '无主键' :
              formatValue(key, sizeKeys.includes(key) && stats[key] != null ? Number(stats[key]) : stats[key],row.exact || native)}</dd></div>)}</dl>
          {tab === 'overview' && !native && <>
            <button className="cat-link" disabled={counting} title="按需执行 COUNT，大表可能耗时较长" onClick={count}>
              {counting ? '正在计数…' : '获取精确行数'}</button>
            {!driver && <button className="cat-link" onClick={attributes}>完整属性</button>}
            {error && <p className="cat-warning">{error}</p>}
          </>}
          {tab === 'usage' && <p>累计值受数据库统计重置时间影响。</p>}
        </>}
        {tab === 'fields' && <>
          {!row.fields.length && <p>尚未获取字段信息</p>}
          {row.fields.map(f => <article key={f.name}><strong translate="no">{f.name}</strong>
            <code>{f.type}</code>
            {(f.primary === true || f.primary === 1 || f.isPrimaryKey || f.primaryKey) && <b>主键</b>}
            {typeof f.nullable === 'boolean' && <span>{f.nullable ? '可空' : '非空'}</span>}
            {f.comment && <p>{f.comment}</p>}</article>)}
        </>}
        {tab === 'indexes' && <>
          {row.primary && <article><strong>主键</strong><code>{row.primary}</code></article>}
          {design?.indexes.map(index => <article key={index.name}><strong>{index.name}</strong><b>{index.type}</b>
            {indexStats.has(index.name) && <span>{indexStats.get(index.name).method} · {formatBytes(Number(indexStats.get(index.name).size))}</span>}
            <p>{index.columns.map(id => design.columns.find(c => c._id === id)?.name ?? '表达式').join(', ')}</p></article>)}
          {design && !design.indexes.length && !row.primary && <p>暂无索引</p>}
        </>}
        {tab === 'relations' && <>
          {!isMock && <button className="cat-link" onClick={diagram}>查看 ER 图</button>}
          <h4>引用的表</h4>
          {design?.foreignKeys.map(f => <article key={f.name}><strong>{f.referencedTable}</strong>
            <p>{f.columns.map(id => design.columns.find(c => c._id === id)?.name).join(', ')} → {f.referencedColumns.join(', ')}</p></article>)}
          {design && !design.foreignKeys.length && <p>无外键</p>}
          <h4>引用此表的表</h4>
          {row.incoming.map((f,i) => <article key={i}>{f.fromSchema}.{f.from} · {f.constraint}</article>)}
          {!row.incoming.length && <p>{meta.relationError || (meta.relations ? '暂无引用' : '未获取反向引用')}</p>}
        </>}
        {tab === 'sql' && source && <>
          <button className="cat-link" onClick={() => copy(source)}>复制 DDL</button>
          <button className="cat-link" onClick={() => useQueryTabsStore.getState().addQueryTab({
            ...target, connectionName:connection.name, title:'DDL · ' + row.name, initialSql:source, autoRun:false
          })}>在查询编辑器打开</button>
          <Sql source={source} />
        </>}
      </div>
    </aside>
  )
}
