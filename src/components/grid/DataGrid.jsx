import { useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Key } from '@phosphor-icons/react'
import CellRenderer from '../query/CellRenderer'

// Row and column ids are always source indices, even when the view is filtered or reordered.
export default function DataGrid({
  scroll,
  names,
  visible,
  indexes,
  rowAt,
  width,
  resize,
  fit,
  indexWidth,
  numberAt,
  selected,
  onSelect,
  onSelectAll,
  sort,
  sortBy,
  frozen,
  fill = false,
  drafts,
  edit,
  rowMenu,
  headerMenu,
  indexMenu,
  fields,
  metadata,
  renderCell,
  cellProps,
  onKeyDown,
  onPaste,
  onMouseDown,
  rowHeight = 33,
  empty
}) {
  const allRef = useRef(null)
  useLayoutEffect(() => {
    if (allRef.current) allRef.current.indeterminate = selected.size > 0 && !indexes.every((i) => selected.has(i))
  }, [selected, indexes])
  const rows = useVirtualizer({
    count: indexes.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 8
  })
  const wide = visible.length > 36 && !fill
  const cols = useVirtualizer({
    horizontal: true,
    count: wide ? visible.length : 0,
    getScrollElement: () => scroll.current,
    estimateSize: (k) => width(visible[k]),
    paddingStart: indexWidth,
    overscan: 4
  })
  const sizes = visible.map(width)
  const sizeKey = sizes.join(',')
  useLayoutEffect(() => {
    cols.measure()
  }, [sizeKey, indexWidth])
  useLayoutEffect(() => {
    rows.measure()
  }, [rowHeight])
  const rendered = rows.getVirtualItems()
  const virtualColumns = cols.getVirtualItems()
  const first = wide && virtualColumns.length ? virtualColumns[0].index : 0
  const end = wide && virtualColumns.length ? virtualColumns.at(-1).index + 1 : visible.length
  const shown = visible.slice(first, end)
  const before = sizes.slice(frozen ? 1 : 0, first).reduce((n, v) => n + v, 0)
  const after = sizes.slice(end).reduce((n, v) => n + v, 0)
  const total = indexWidth + sizes.reduce((n, v) => n + v, 0)
  const colList = (render, space) => (
    <>
      {first > 0 && frozen && render(visible[0])}
      {before > 0 && space(before, 'before')}
      {shown.map((c) => render(c))}
      {after > 0 && space(after, 'after')}
    </>
  )
  const sticky = (c) => frozen && visible[0] === c
  const header = (c) => {
    const rank = sort.findIndex((s) => s.col === c)
    const field = fields?.[c]
    const note = metadata?.(c)
    return (
      <th
        key={c}
        className={sticky(c) ? 'fixed' : ''}
        title={(field?.hint || names[c]) + '\n单击排序，按住 Shift 添加排序'}
        aria-sort={rank < 0 ? 'none' : sort[rank].dir === 1 ? 'ascending' : 'descending'}
        onClick={(e) => sortBy(c, e.shiftKey)}
        onContextMenu={(e) => headerMenu?.(e, c)}
      >
        {field?.primary && <Key className="ng-key" weight="fill" />}
        {names[c]}
        {rank >= 0 && (sort[rank].dir === 1 ? ' ↑' : ' ↓') + (rank + 1)}
        {note && <small className="ng-meta">{note}</small>}
        <span
          className="nq-resize"
          title="拖动调整列宽，双击自动适配"
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation()
            fit?.(c)
          }}
          onMouseDown={(e) => resize(e, names[c])}
        />
      </th>
    )
  }
  return (
    <div
      className="nq-scroll ng-grid"
      ref={scroll}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onMouseDown={onMouseDown}
      style={{ '--ng-index': indexWidth + 'px', '--ng-height': rowHeight + 'px' }}
    >
      <table style={{ width: total, minWidth: fill ? '100%' : 0 }}>
        <colgroup>
          <col style={{ width: indexWidth }} />
          {colList(
            (c) => (
              <col key={c} style={{ width: fill && c === visible.at(-1) ? 'auto' : width(c) }} />
            ),
            (w, key) => (
              <col key={key} style={{ width: w }} />
            )
          )}
        </colgroup>
        <thead>
          <tr>
            <th className="nq-row-index" scope="col" aria-label="序号">
              <div>
                <input
                  type="checkbox"
                  ref={allRef}
                  aria-label="全选当前视图"
                  checked={!!indexes.length && indexes.every((i) => selected.has(i))}
                  onChange={(e) => onSelectAll(e.target.checked)}
                />
                <span aria-hidden="true">{numberAt === false ? '' : '#'}</span>
              </div>
            </th>
            {colList(header, (_, key) => (
              <th key={key} aria-hidden />
            ))}
          </tr>
        </thead>
        <tbody>
          {!!rendered.length && <tr aria-hidden style={{ height: rendered[0].start }} />}
          {rendered.map((v) => {
            const i = indexes[v.index],
              row = rowAt(i),
              draft = drafts.get(i)
            return (
              <tr
                key={i}
                data-index={v.index}
                className={[
                  draft?.deleted ? 'deleted' : draft?.add ? 'added' : draft ? 'changed' : '',
                  selected.has(i) ? 'chosen' : ''
                ].join(' ')}
              >
                <td
                  className="nq-row-index"
                  onContextMenu={(e) => indexMenu?.(e, i)}
                  onClick={(e) => {
                    if (e.target.tagName !== 'INPUT') onSelect(i, !selected.has(i), e)
                  }}
                >
                  <div>
                    <input
                      type="checkbox"
                      checked={selected.has(i)}
                      aria-label={'选择第 ' + (v.index + 1) + ' 行'}
                      onChange={(e) => onSelect(i, e.target.checked, e.nativeEvent)}
                    />
                    <span>{numberAt === false ? '' : i < 0 ? '+' : numberAt ? numberAt(i) : v.index + 1}</span>
                  </div>
                </td>
                {colList(
                  (c) => {
                    const extra = cellProps?.(i, c)
                    return (
                      <td
                        key={c}
                        data-row={i}
                        data-col={c}
                        data-numeric={['number', 'bigint'].includes(typeof row[c])}
                        onDoubleClick={() => edit(i, c)}
                        onContextMenu={(e) => rowMenu(e, i, c)}
                        {...extra}
                        className={(sticky(c) ? 'fixed ' : '') + (extra?.className || '')}
                      >
                        {renderCell ? (
                          renderCell(i, c, row[c])
                        ) : row[c] === undefined ? (
                          <small>默认值</small>
                        ) : row[c] === '' ? (
                          <small>空字符串</small>
                        ) : (
                          <CellRenderer value={row[c]} />
                        )}
                      </td>
                    )
                  },
                  (_, key) => (
                    <td key={key} aria-hidden />
                  )
                )}
              </tr>
            )
          })}
          {!!rendered.length && (
            <tr aria-hidden style={{ height: Math.max(0, rows.getTotalSize() - rendered.at(-1).end) }} />
          )}
        </tbody>
      </table>
      {!indexes.length && <p className="nq-empty">{empty}</p>}
    </div>
  )
}
