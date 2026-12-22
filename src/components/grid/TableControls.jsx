import { useState, useEffect, useRef } from 'react'
import { ArrowLineLeft, ArrowLineRight, ArrowLeft, ArrowRight, X, Copy, PencilSimple } from '@phosphor-icons/react'
import TableFilterPanel, { filterNeedsValue, TableFilterSummary } from '../TableFilterPanel'
import { textOf } from './values'

export function Filters({ filter, expanded, setExpanded, model, layout, setDraft, draft }) {
  const first = layout.names[0]
  const rows = draft.filters.length
    ? draft.filters
    : [{ column: first, operator: 'contains', value: '', group: 1 }]
  const apply = async (value) => {
    const filters = value?.filters
      .map((r) => ({ ...r, value: filterNeedsValue(r.operator) ? r.value : '' }))
      .sort((a, b) => (a.group || 1) - (b.group || 1))
    if (await model.navigate({ filter: filters?.length ? { ...value, filters } : null, offset: 0 })) {
      setExpanded(false)
      setDraft(filters?.length ? { ...value, filters } : { filters: [], logic: 'AND', groupLogic: 'AND' })
    }
  }
  if (!expanded)
    return filter?.filters.length ? (
      <div className="nx-table-summary">
        <TableFilterSummary
          filter={filter}
          onEdit={() => {
            setDraft(filter)
            setExpanded(true)
          }}
          onRemove={(index) => apply({ ...filter, filters: filter.filters.filter((_, j) => j !== index) })}
          onReset={() => apply(null)}
        />
      </div>
    ) : null
  const ready = rows.every(
    (r) => layout.names.includes(r.column) && (!filterNeedsValue(r.operator) || String(r.value).length)
  )
  return (
    <TableFilterPanel
      availableColumns={layout.names}
      fields={model.page.fields}
      storageKey={layout.key + '.filters'}
      groupLogic={draft.groupLogic || 'AND'}
      onGroupLogic={(groupLogic) => setDraft({ ...draft, groupLogic })}
      onPreset={setDraft}
      filterDraft={rows}
      filterLogic={draft.logic}
      appliedFilter={filter}
      canApplyFilter={ready && !model.busy}
      onChangeLogic={(logic) => setDraft({ ...draft, logic })}
      onUpdateRow={(index, change) =>
        setDraft({ ...draft, filters: rows.map((r, i) => (i === index ? { ...r, ...change } : r)) })
      }
      onAddRow={() =>
        setDraft({
          ...draft,
          filters: [...rows, { column: first, operator: 'contains', value: '', group: rows.at(-1).group || 1 }]
        })
      }
      onRemoveRow={(index) => setDraft({ ...draft, filters: rows.filter((_, i) => index !== i) })}
      onApplyFilter={() => ready && apply({ ...draft, filters: rows })}
      onResetFilter={() => apply(null)}
      onClose={() => setExpanded(false)}
    />
  )
}

export function TablePager({ model, selected, stats, matched, viewSql, visible }) {
  const { page, busy, navigate, count, auto, setAuto } = model
  const { offset, limit, total, hasNext } = page
  const current = 1 + Math.floor(offset / limit)
  const pages = total == null ? null : Math.max(1, Math.ceil(total / limit))
  const [number, setNumber] = useState(null)
  const go = async (n) => {
    if (!Number.isSafeInteger(n * limit) || !Number.isInteger(n) || n < 1 || n === current) return setNumber(null)
    const desired = Math.min(pages ?? n, n)
    await navigate({
      offset: (desired - 1) * limit,
      after: desired === current + 1 ? page.nextKey : null,
      count: total != null
    })
    setNumber(null)
  }
  const last = async () => {
    const size = pages ?? Math.ceil((await count()) / limit)
    if (size) void go(size)
  }
  return (
    <footer className="nx-q nt-footer">
      {!page.token ? (
        <span>尚未加载</span>
      ) : total != null ? (
        <strong>共 {total} 条</strong>
      ) : (
        <>
          <span>
            第 {offset + 1}–{offset + page.rows.length} 条
          </span>
          <button disabled={busy} onClick={() => count()}>
            获取总数
          </button>
        </>
      )}
      {matched != null && <span>匹配 {matched} 条</span>}
      {!!selected && <strong>已选 {selected} 条</strong>}
      <span>{visible} 个字段</span>
      <span>{page.durationMs ?? '—'} 毫秒</span>
      <button onClick={viewSql} disabled={!page.sql}>
        查看语句
      </button>
      <select title="自动刷新" value={auto} onChange={(e) => setAuto(+e.target.value)}>
        <option value={0}>手动刷新</option>
        {[5, 10, 30].map((n) => (
          <option key={n} value={n}>
            每 {n} 秒
          </option>
        ))}
      </select>
      <span className="nt-stats" title={stats || ''}>
        {stats}
      </span>
      <select
        aria-label="每页数量"
        value={limit}
        disabled={busy}
        onChange={(e) => navigate({ limit: +e.target.value, offset: 0 })}
      >
        {[30, 50, 100, 200, 500].map((n) => (
          <option key={n} value={n}>
            {n} 条/页
          </option>
        ))}
      </select>
      <nav>
        <button title="首页" disabled={busy || !offset} onClick={() => go(1)}>
          <ArrowLineLeft />
        </button>
        <button title="上一页" disabled={busy || !offset} onClick={() => go(current - 1)}>
          <ArrowLeft />
        </button>
        <input
          aria-label="跳转页码"
          inputMode="numeric"
          disabled={busy}
          value={number ?? current}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))}
          onBlur={() => setNumber(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void go(+number)
            if (e.key === 'Escape') setNumber(null)
          }}
        />
        {pages != null && <span>/ {pages}</span>}
        <button title="下一页" disabled={busy || !hasNext} onClick={() => go(current + 1)}>
          <ArrowRight />
        </button>
        <button title="末页" disabled={busy || !hasNext} onClick={last}>
          <ArrowLineRight />
        </button>
      </nav>
    </footer>
  )
}

export function RecordDetails({ model, selection, indexes, close, edit, view, copy, render, relation, full }) {
  const [size, setSize] = useState(336)
  const [term, setTerm] = useState('')
  const pos = Math.max(0, indexes.indexOf(selection.row ?? selection.ids[0]))
  const i = indexes[pos]
  const start = useRef()
  const body = useRef()
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [i])
  return (
    <aside className={'nx-q nt-details' + (full ? ' full' : '')} style={{ width: full ? '100%' : size }}>
      {!full && (
        <div
          className="nt-splitter"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            start.current = e.clientX + size
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setSize(Math.max(260, Math.min(720, start.current - e.clientX)))
          }}
        />
      )}
      <div className="nt-detail-heading">
        <strong>记录详情</strong>
        <span className="nq-spacer" />
        <button
          title="上一条"
          disabled={!pos}
          onClick={() => selection.focus(indexes[pos - 1], undefined, false, true)}
        >
          <ArrowLeft />
        </button>
        <span>
          {indexes.length ? pos + 1 : 0} / {indexes.length}
        </span>
        <button
          title="下一条"
          disabled={pos >= indexes.length - 1}
          onClick={() => selection.focus(indexes[pos + 1], undefined, false, true)}
        >
          <ArrowRight />
        </button>
        <button title="收起详情" onClick={close}>
          <X />
        </button>
      </div>
      <input
        type="search"
        placeholder="搜索字段名称或注释"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
      />
      <div ref={body} className="nt-detail-fields">
        {i == null ? (
          <p>暂无记录</p>
        ) : (
          model.page.fields.map(
            (f, c) =>
              (f.name + ' ' + (f.comment || '')).toLowerCase().includes(term.toLowerCase()) && (
                <div key={f.name}>
                  <div className="nt-detail-heading">
                    <button title="复制字段名" onClick={() => copy(f.name)}>
                      {f.name}
                    </button>
                    <small>{f.type}</small>
                    <span className="nq-spacer" />
                    {f.ref && <button onClick={() => relation(i, c)}>关联</button>}
                    <button title="复制值" onClick={() => selection.copyRows([i], [c], false)}>
                      <Copy />
                    </button>
                    {model.canEdit(i, c) && (
                      <button title="编辑" onClick={() => edit(i, c, true)}>
                        <PencilSimple />
                      </button>
                    )}
                  </div>
                  {f.comment && <small>{f.comment}</small>}
                  <div className="nt-detail-value" onDoubleClick={() => view(i, c)}>
                    {render(i, c, model.cell(i, c))}
                  </div>
                  {model.cell(i, c)?.deferred && <button onClick={() => view(i, c)}>查看完整内容</button>}
                </div>
              )
          )
        )}
      </div>
    </aside>
  )
}
