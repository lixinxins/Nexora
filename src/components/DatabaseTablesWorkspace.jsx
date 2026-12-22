import { createPortal } from 'react-dom'
import { getPreference } from '../stores/usePreferences'
import { useGlobalCloseMenu } from '../hooks/useGlobalCloseMenu'
import { useToast } from '../contexts/ToastContext'
import { changeSelectedTables } from '../stores/tabs/changeSelectedTables'
import { backend, isMock } from '@/services/backend'
import { getEngineCapabilities } from '@/shared/engine-capabilities'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowsClockwise,
  Broom,
  CaretDown,
  CaretRight,
  Columns,
  Code,
  Copy,
  Database,
  DownloadSimple,
  FileCode,
  FolderOpen,
  Info,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Trash,
  UploadSimple,
  Wrench
} from '@phosphor-icons/react'
import { useTabStore } from '../stores/useTabStore'
import { maintenance } from '../shared/table-maintenance'
import { useCatalog } from './catalog/useCatalog'
import { sizeKeys, labelFor, sumKnown, formatValue } from './catalog/model'
import CatalogGrid from './catalog/CatalogGrid'
import TableDetails from './catalog/TableDetails'
import TableMaintenanceDialog from './TableMaintenanceDialog'
import '../styles/components/table-catalog.css'
import { useConfirmDialog } from './ConfirmDialog'
function DatabaseTablesWorkspace({
  searchRequest,
  schemaName,
  active,
  connection,
  database,
  onOpenTable,
  onDesignTable,
  onCreateTable,
  onRenameTable,
  onDeleteTable,
  onTruncateTable,
  onCopyTable,
  onSelectImportTable,
  onSelectExportTable,
  onGenerateSql,
  onShowTableInfo,
  onCopySqlStatement,
  onExportDataDictionary
}) {
  const queryDriver = connection.queryDriver
  const { confirm, confirmDialog } = useConfirmDialog()
  const searchInput = useRef(null)
  useEffect(() => {
    if (!searchRequest) return
    searchInput.current?.focus({ preventScroll: true })
    searchInput.current?.select()
  }, [searchRequest])
  const { showToast } = useToast()
  const catalog = useCatalog(connection, database, schemaName, active)
  const { rows, sorted, meta, object, native, keys, search, target } = catalog
  const [selection, setSelection] = useState(new Set())
  const [current, show] = useState(null)
  const [task, setTask] = useState(null)
  const [minimized, minimize] = useState(false)
  const [contextMenu, setContextMenu] = useState(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [popup, setPopup] = useState('')
  useEffect(() => {
    if (!active) { setPopup(''); setContextMenu(null) }
  }, [active])
  const options = queryDriver ? [] : getEngineCapabilities(connection.engine)?.maintenance || []
  const selected = selection.size ? sorted.filter(row => selection.has(row.name)) : []
  const selectedNames = new Set(selected.map(r => r.name))
  const tables = selected.map(r => r.table)
  const detail = current == null ? null : sorted.find(row => row.name === current)
  const open = table => onOpenTable(connection, database, table)
  const design = table => onDesignTable(connection, database, table)
  const clear = () => setSelection(new Set())
  function tool(mode, row) {
    const source = row ? { ...target, tableName: row.name } : target
    const config = !row && selected.length ? { selected: [...selectedNames], scope: 'multi' } : {}
    useTabStore.getState().openTool(mode, { source, config })
  }
  function maintain(kind, list) {
    if (!task) setTask({kind, tables:list})
    else showToast('info','请先关闭上一次维护报告')
    minimize(false)
    setContextMenu(null)
    setPopup('')
  }
  useGlobalCloseMenu(!!contextMenu, () => setContextMenu(null), '.cat-context-menu')
  useGlobalCloseMenu(!!popup, () => setPopup(''), '.cat-popup')
  const menu = (e, table) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX || rect.right, y = e.clientY || rect.bottom
    setContextMenu({ x: Math.max(0, Math.min(x,window.innerWidth-216)), y:Math.max(0,Math.min(y,window.innerHeight-405)), table })
  }
  async function batch(action) {
    if (batchBusy || !tables.length) return
    setPopup('')
    setBatchBusy(true)
    try {
      if (action === 'truncate' || action === 'delete') {
        await changeSelectedTables(connection,database,tables,action,{confirm,showToast},() => {clear(); show(null); catalog.reloadStats()})
      } else if (action === 'dictionary') {
        await onExportDataDictionary(connection,{...database, tables})
      } else {
        const result = await backend.databases.exportSql(connection.id,database.name,undefined,
          action === 'full',schemaName,[...selectedNames])
        if (!result.canceled) showToast(result.success ? 'success':'error', result.message || '导出失败')
      }
    } catch (e) { showToast('error',e.message) }
    finally { setBatchBusy(false) }
  }
  const aggregate = (list, key) => {
    const total = sumKnown(list,key)
    return total == null ? '—' : formatValue(key,total,key === 'rows' && list.every(r => r.exact))
  }
  const columnPicker = (
    <div className="cat-popup" onClick={e => e.stopPropagation()}>
      <button aria-expanded={popup === 'columns'} onClick={() => setPopup(popup === 'columns' ? '' : 'columns')}>
        <Columns />列设置<CaretDown />
      </button>
      {popup === 'columns' && <div className="cat-popover">
        {catalog.columns.map(c => <label key={c.key}>
          <input type="checkbox" checked={catalog.visible.some(v => v.key === c.key)} disabled={c.key === 'name'}
            onChange={e => catalog.toggle(c.key, e.target.checked)} />{c.label}
        </label>)}
        <button onClick={catalog.reset}>恢复默认列宽和显示</button>
      </div>}
    </div>
  )
  return (
    <>
      <section className={'database-tables-workspace cat-workspace' + (active ? ' active' : '')}>
        <header className="database-tables-header">
          <div className="database-tables-title">
            <span><Database weight="duotone" /></span>
            <div>
              <h2 title={database.name}><span translate="no">{database.name}{schemaName && ' / ' + schemaName}</span>
                {connection.environment === 'production' && <span className="connection-env-badge prod">PROD</span>}
                {connection.environment === 'staging' && <span className="connection-env-badge test">TEST</span>}
                {connection.environment === 'development' && <span className="connection-env-badge dev">DEV</span>}
              </h2>
              <p>{connection.name} · {connection.engine}</p>
            </div>
          </div>
          <div className="database-tables-actions">
            {!!selected.length ? <>
              <button className="action-btn" onClick={clear} disabled={batchBusy}>取消选择 ({selected.length})</button>
              <div className="cat-popup" onClick={e => e.stopPropagation()}>
                <button disabled={batchBusy} onClick={() => setPopup(popup === 'batch' ? '' : 'batch')}>
                  {batchBusy ? '处理中…' : '批量操作'}<CaretDown /></button>
                {popup === 'batch' && <div className="cat-popover">
                  {!isMock && <>
                    <button onClick={() => batch('schema')}>导出表结构 SQL</button>
                    <button onClick={() => batch('full')}>导出结构和数据 SQL</button>
                  </>}
                  <button onClick={() => batch('dictionary')}>生成数据字典</button>
                  {!isMock && ['er','transfer'].map(mode => <button key={mode} onClick={() => { setPopup(''); tool(mode) }}>
                    {mode === 'er' ? '生成 ER 图' : '数据传输'}</button>)}
                  {options.map(kind => <button key={kind} onClick={() => maintain(kind,tables)}>{maintenance[kind].label}</button>)}
                  <button className="danger" onClick={() => batch('truncate')}>清空选中的表</button>
                  <button className="danger" onClick={() => batch('delete')}>删除选中的表</button>
                </div>}
              </div>
            </> : !queryDriver && <>
              <button className="action-btn primary" onClick={() => onCreateTable(connection,database)}><Plus />新建表</button>
              <button className="action-btn" onClick={() => onSelectImportTable(connection,database)}><UploadSimple />导入 CSV</button>
              <button className="action-btn" onClick={() => onSelectExportTable(connection,database)}><DownloadSimple />导出 CSV</button>
              <button className="action-btn" onClick={() => onExportDataDictionary(connection,database)}><FileCode />数据字典</button>
              {!isMock && <button className="action-btn" onClick={() => tool('er')}>ER 图</button>}
            </>}
            <button className="action-btn" disabled={batchBusy || catalog.refreshing || meta.loading}
              onClick={() => { clear(); void catalog.refresh() }}><ArrowsClockwise />刷新</button>
          </div>
          <div className="cat-search">
            <select aria-label="搜索范围" value={catalog.mode} onChange={e => { clear(); catalog.setMode(e.target.value) }}>
              <option value="all">{native ? '名称' : '全部'}</option>
              <option value="prefix">前缀</option>
              {!native && <option value="field">字段</option>}
            </select>
            <label className="database-tables-search"><MagnifyingGlass />
              <input ref={searchInput} value={search} disabled={batchBusy} type="search"
                onChange={e => {clear(); catalog.setSearch(e.target.value)}}
                placeholder={native ? '搜索' + object + '名称' : '搜索表名、注释或字段'} aria-label="筛选数据库表" /></label>
          </div>
        </header>
        <div className="cat-summary">
          <span>{object}总数 <strong>{rows.length.toLocaleString()}</strong></span>
          {['rows',...sizeKeys].filter(k => keys.has(k)).map(k => <span key={k} title="仅在全部对象都有统计值时汇总">
            {k === 'rows' ? '总行数' : labelFor(k)} <strong>{meta.loading ? '…' : aggregate(rows,k)}</strong></span>)}
          {keys.has('primary') && <span>无主键 <strong>{rows.some(r => r.primary == null) ? '—' : rows.filter(r => r.primary === '').length}</strong></span>}
          {keys.has('comment') && <span>无注释 <strong>{rows.some(r => r.comment == null) ? '—' : rows.filter(r => !r.comment.trim()).length}</strong></span>}
          {native && <span>打开详情按需读取{object}信息</span>}
          {(catalog.refreshing || meta.loading) && <progress aria-label="正在加载统计信息" />}
        </div>
        {!native && <div className="cat-filterbar">
          <div className="cat-filters">
            {catalog.filters.map(f => <button key={f.id} disabled={batchBusy} aria-pressed={catalog.filter === f.id}
              title={['data','empty'].includes(f.id) ? '按已知行数筛选，估算值可能有偏差' : undefined}
              onClick={() => {clear(); catalog.setFilter(f.id)}}>{f.label} <small>{f.count}</small></button>)}
            {catalog.filter === 'large' && <label>≥ <input type="number" min="1" aria-label="大表阈值 MB" value={catalog.threshold}
              onChange={e => {clear();catalog.setThreshold(Math.max(1, Number(e.target.value) || 1))}} /> MB</label>}
          </div>
          {columnPicker}
        </div>}
        {meta.error && <div className="cat-error" role="alert">部分信息未加载 · {meta.error} <button onClick={catalog.refresh}>重试</button></div>}
        <div className="cat-body">
          <CatalogGrid catalog={catalog} driver={queryDriver} selected={selectedNames} changeSelection={setSelection}
            open={open} design={design} menu={menu} show={show} current={current} busy={batchBusy}
            doubleDesign={!queryDriver && getPreference('openTable') === 'design'} />
          {detail && <TableDetails key={detail.name + ':' + catalog.version} row={detail} catalog={catalog} connection={connection}
            close={() => show(null)} diagram={() => tool('er',detail)} attributes={() => onShowTableInfo(connection,database,detail.table)} />}
        </div>
        <footer className="cat-footer">
          <span>显示 {sorted.length} / {rows.length}</span>
          {!!selected.length && <span>已选 {selected.length} · {aggregate(selected,'totalSize')}</span>}
          <span className="nq-spacer" />
          {!native && <span>≈ 估算值　— 暂无数据</span>}
          <span>{catalog.refreshing ? '正在刷新…' : meta.loading ? '正在读取统计…' : meta.time ? '统计更新于 ' + meta.time : isMock ? '模拟数据' : ''}</span>
        </footer>
        {task && <TableMaintenanceDialog connection={connection} database={database} table={task.tables[0]}
          tables={task.tables} kind={task.kind} minimized={minimized || !active} hidden={!active} onMinimize={() => minimize(true)}
          onRestore={() => minimize(false)} onClose={executed => {setTask(null);minimize(false);if (executed) void catalog.refresh()}} />}
        {active && contextMenu && createPortal(
          <div
            className="connection-context-menu cat-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                onOpenTable(connection, database, contextMenu.table)
                setContextMenu(null)
              }}
            >
              <FolderOpen />
              打开表数据
            </button>
            <button onClick={() => {show(contextMenu.table.name);setContextMenu(null)}}><Info />查看详情</button>
            {queryDriver ? (
              <>
                <button type="button" onClick={() => {
                  onGenerateSql?.(connection, database, contextMenu.table, 'select')
                  setContextMenu(null)
                }}>
                  <Code />
                  新建查询
                </button>
                <button type="button" onClick={() => {
                  void navigator.clipboard.writeText(contextMenu.table.name)
                  setContextMenu(null)
                }}>
                  <Copy />
                  复制名称
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onDesignTable(connection, database, contextMenu.table)
                    setContextMenu(null)
                  }}
                >
                  <PencilSimple />
                  设计表
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRenameTable(connection, database, contextMenu.table)
                    setContextMenu(null)
                  }}
                >
                  <PencilSimple />
                  编辑表名称
                </button>
                <div className="context-submenu-host">
                  <button type="button">
                    <Copy />
                    <span className="context-menu-label">复制表</span>
                    <CaretRight className="context-submenu-caret" />
                  </button>
                  <div
                    className={`connection-context-menu context-submenu${contextMenu.x > window.innerWidth - 390 ? ' left' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onCopyTable(connection, database, contextMenu.table, false)
                        setContextMenu(null)
                      }}
                    >
                      <Copy />
                      仅复制结构
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onCopyTable(connection, database, contextMenu.table, true)
                        setContextMenu(null)
                      }}
                    >
                      <Copy weight="fill" />
                      复制结构和数据
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onShowTableInfo?.(connection, database, contextMenu.table)
                    setContextMenu(null)
                  }}
                >
                  <Info />
                  查看表属性与信息
                </button>
                <span className="context-menu-divider" />
                <div className="context-submenu-host">
                  <button type="button">
                    <FileCode />
                    <span className="context-menu-label">生成 SQL</span>
                    <CaretRight className="context-submenu-caret" />
                  </button>
                  <div
                    className={`connection-context-menu context-submenu${contextMenu.x > window.innerWidth - 390 ? ' left' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onGenerateSql?.(connection, database, contextMenu.table, 'select')
                        setContextMenu(null)
                      }}
                    >
                      <Code />
                      生成 SELECT 语句
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onGenerateSql?.(connection, database, contextMenu.table, 'insert')
                        setContextMenu(null)
                      }}
                    >
                      <Code />
                      生成 INSERT 模板
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onGenerateSql?.(connection, database, contextMenu.table, 'update')
                        setContextMenu(null)
                      }}
                    >
                      <Code />
                      生成 UPDATE 模板
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onGenerateSql?.(connection, database, contextMenu.table, 'delete')
                        setContextMenu(null)
                      }}
                    >
                      <Code />
                      生成 DELETE 模板
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onGenerateSql?.(connection, database, contextMenu.table, 'ddl')
                        setContextMenu(null)
                      }}
                    >
                      <FileCode />
                      查看建表 DDL
                    </button>
                  </div>
                </div>
                {!!options.length && <div className="context-submenu-host">
                  <button type="button"><Wrench /><span className="context-menu-label">表维护</span><CaretRight className="context-submenu-caret" /></button>
                  <div className={'connection-context-menu context-submenu' + (contextMenu.x > window.innerWidth - 390 ? ' left' : '')}>
                    {options.map(kind => <button key={kind} onClick={() => maintain(kind,[contextMenu.table])}>
                      <Wrench />{maintenance[kind].label}
                    </button>)}
                  </div>
                </div>}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(contextMenu.table.name)
                    setContextMenu(null)
                  }}
                >
                  <Copy />
                  复制表名称
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void onCopySqlStatement?.(connection, database, contextMenu.table, 'select')
                    setContextMenu(null)
                  }}
                >
                  <Copy />
                  复制 SELECT 语句
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void onCopySqlStatement?.(connection, database, contextMenu.table, 'insert')
                    setContextMenu(null)
                  }}
                >
                  <Copy />
                  复制 INSERT 语句
                </button>
                <span className="context-menu-divider" />
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    onTruncateTable(connection, database, contextMenu.table)
                    setContextMenu(null)
                  }}
                >
                  <Broom />
                  清空表数据
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    onDeleteTable(connection, database, contextMenu.table)
                    setContextMenu(null)
                  }}
                >
                  <Trash />
                  删除表
                </button>
              </>
            )}
          </div>, document.body
        )}
      </section>
      {confirmDialog}
    </>
  )
}
export default DatabaseTablesWorkspace
