import { useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { CaretUp, CaretDown, Rows, DotsThree, FolderOpen, PencilSimple, SidebarSimple } from '@phosphor-icons/react'
import { formatValue } from './model'
import { startResize } from './useCatalog'

export default function CatalogGrid({ catalog, driver, selected, changeSelection, open, design, menu, show, current, busy, doubleDesign }) {
  const { sorted, visible, sort, setSort, resize, meta } = catalog
  const scroll = useRef(null)
  const virtual = useVirtualizer({ count: sorted.length, getScrollElement: () => scroll.current,
    estimateSize: () => 37, overscan: 10, getItemKey: i => sorted[i].name })
  const items = virtual.getVirtualItems()
  const all = sorted.length > 0 && selected.size === sorted.length
  const width = visible.reduce((total, c) => total + c.width, driver ? 104 : 168)
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [catalog.filter, catalog.search, catalog.mode, sort])
  const spacer = height => height > 0 && <tr aria-hidden="true" className="cat-spacer"><td colSpan={visible.length + 2} style={{ height }} /></tr>
  return (
    <div ref={scroll} className="database-tables-content cat-grid" aria-busy={!!meta.loading}>
      <table className="db-tables-table" style={{ minWidth: width }}>
        <colgroup>
          {!driver && <col style={{ width: 36 }} />}
          {visible.map(c => <col key={c.key} style={{width:c.width}} />)}
          <col style={{width:driver ? 104 : 132}} />
        </colgroup>
        <thead><tr>
          {!driver && <th><input type="checkbox" checked={all} aria-label="全选当前列表"
            disabled={busy || !sorted.length} ref={el => { if (el) el.indeterminate = selected.size > 0 && !all }}
            onChange={() => changeSelection(all ? new Set() : new Set(sorted.map(r => r.name)))} /></th>}
          {visible.map(c => (
            <th key={c.key} className={c.numeric ? 'cat-num' : ''} aria-sort={sort.key !== c.key ? 'none' : sort.direction > 0 ? 'ascending' : 'descending'}>
              <button onClick={() => setSort({ key: c.key, direction: sort.key === c.key ? -sort.direction : 1 })}>
                {c.label}{sort.key === c.key && (sort.direction === 1 ? <CaretUp /> : <CaretDown />)}
              </button>
              <span className="cat-resize" title="拖动调整列宽" onPointerDown={e => startResize(e,c.width,w => resize(c.key,w))} />
            </th>
          ))}
          <th className="cat-actions">操作</th>
        </tr></thead>
        <tbody>
          {spacer(items[0]?.start)}
          {items.map(item => {
            const r = sorted[item.index]
            const t = r.table
            const checked = selected.has(r.name)
            return (
              <tr key={item.key} className={checked || current === r.name ? 'selected' : ''}
                onDoubleClick={e => { if (!e.target.closest('input,button')) (doubleDesign ? design : open)(t) }}
                onContextMenu={e => menu(e,t)}>
                {!driver && <td><input type="checkbox" aria-label={'选择 ' + r.name} checked={checked} disabled={busy}
                  onChange={() => {
                    const next = new Set(selected)
                    if (checked) next.delete(r.name)
                    else next.add(r.name)
                    changeSelection(next)
                  }} /></td>}
                {visible.map(({key, numeric}) => {
                  const value = r[key]
                  const formatted = key === 'primary' && value === '' ? '无主键'
                    : value == null && meta.loading ? '…' : formatValue(key, value, r.exact)
                  return <td key={key} className={(numeric ? 'cat-num ' : '') + (key === 'comment' ? 'table-comment-cell' : '')}
                    title={key === 'rows' ? (r.exact ? '精确计数' : value == null ? '暂无统计，打开详情可精确计数' : '估算值，打开详情可精确计数') : formatted}>
                    {key === 'name' ? <button className="table-name-cell"
                      onClick={e => { if (!doubleDesign && e.detail < 2) open(t); else if (doubleDesign && (!e.detail || e.detail === 2)) design(t) }}>
                      <Rows className="table-icon" /><span className="table-name-text" translate="no">{r.name}</span>
                    </button> : <span className={formatted === '无主键' ? 'cat-warning' : formatted === '—' ? 'cat-muted' : ''}>{formatted}</span>}
                  </td>
                })}
                <td className="cat-actions"><div className="table-row-actions">
                  <button title="打开数据" onClick={() => open(t)}><FolderOpen /></button>
                  {!driver && <button title="设计表" onClick={() => design(t)}><PencilSimple /></button>}
                  <button title="查看详情" aria-pressed={current === r.name} onClick={() => show(current === r.name ? null : r.name)}><SidebarSimple /></button>
                  <button title="更多操作" onClick={e => menu(e,t)}><DotsThree weight="bold" /></button>
                </div></td>
              </tr>
            )
          })}
          {spacer(virtual.getTotalSize() - (items.at(-1)?.end || 0))}
        </tbody>
      </table>
      {!sorted.length && <div className="database-tables-empty"><Rows />
        <strong>{meta.loading ? '正在加载统计信息…' : catalog.rows.length ? '没有符合条件的对象' : '当前列表为空'}</strong>
        {catalog.rows.length > 0 && <span>请调整搜索或筛选条件</span>}</div>}
    </div>
  )
}
