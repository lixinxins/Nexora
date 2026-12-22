import { useEffect, useRef, useState } from 'react'
import { CaretUp, Check, Funnel, Plus, X } from '@phosphor-icons/react'

export const FILTER_OPERATOR_LABELS = {
  contains: '包含',
  startsWith: '开头是',
  equals: '等于',
  notEquals: '不等于',
  greaterThan: '大于',
  greaterThanOrEqual: '大于等于',
  lessThan: '小于',
  lessThanOrEqual: '小于等于',
  isEmpty: '为空字符串',
  isNull: '为 NULL',
  isEmptyOrNull: '为空或 NULL',
  isNotEmpty: '非空且非 NULL',
  isNotNull: '不为 NULL'
}
export function filterNeedsValue(operator) {
  return !['isEmpty', 'isEmptyOrNull', 'isNotEmpty', 'isNull', 'isNotNull'].includes(operator)
}

export function TableFilterSummary({ filter, onEdit, onRemove, onReset }) {
  return (
    <div className="nx-filter-summary">
      <Funnel weight="fill" />
      <div className="nx-filter-chips">
        {filter.filters.map((row, index) => {
          const label = [row.column, FILTER_OPERATOR_LABELS[row.operator], row.value].filter(Boolean).join(' ')
          return (
            <div key={index} className="nx-filter-item">
              {index > 0 && (
                <small>
                  {(row.group !== filter.filters[index - 1].group ? filter.groupLogic : filter.logic) === 'OR'
                    ? '或'
                    : '且'}
                </small>
              )}
              <div className="table-data-toolbar-filter-capsule">
                <button type="button" className="filter-capsule-main" onClick={onEdit} title={label}>
                  <span>{label}</span>
                </button>
                <button
                  type="button"
                  className="filter-capsule-clear"
                  onClick={() => onRemove(index)}
                  title="删除该条件"
                  aria-label="删除该条件"
                >
                  <X size={12} weight="bold" />
                </button>
              </div>
            </div>
          )
        })}
      </div>
      {filter.filters.length > 1 && (
        <button type="button" className="nx-filter-clear-all" onClick={onReset}>
          清空筛选
        </button>
      )}
    </div>
  )
}

export default function TableFilterPanel({
  availableColumns,
  fields,
  storageKey,
  groupLogic,
  onGroupLogic,
  onPreset,
  filterDraft,
  filterLogic,
  appliedFilter,
  canApplyFilter,
  onChangeLogic,
  onUpdateRow,
  onAddRow,
  onRemoveRow,
  onApplyFilter,
  onResetFilter,
  onClose
}) {
  const rows = useRef(null)
  const [presets, setPresets] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) || '[]')
    } catch {
      return []
    }
  })
  const grouped = filterDraft.some((r) => r.group > 1)
  function remember(list) {
    setPresets(list)
    try {
      localStorage.setItem(storageKey, JSON.stringify(list))
    } catch {}
  }

  const count = filterDraft.length
  const previousCount = useRef(0)
  const multiple = count > 1
  const first = filterDraft[0]
  const canReset = Boolean(
    appliedFilter ||
    multiple ||
    first.value ||
    first.operator !== 'contains' ||
    first.column !== availableColumns[0]
  )

  useEffect(() => {
    if (count > previousCount.current) {
      const row = rows.current?.lastElementChild
      const control = row?.querySelector('input') ?? row?.querySelector('select')
      control?.focus()
      control?.select?.()
    }
    previousCount.current = count
  }, [count])

  function handleKey(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault()
      onApplyFilter()
    }
  }

  return (
    <div className="table-data-filter" role="region" aria-label="筛选条件" onKeyDown={handleKey}>
      <div className="table-data-filter-rows" ref={rows}>
        {filterDraft.map((row, index) => (
          <div className="table-data-filter-row" key={index}>
            {multiple && (
              <select
                aria-label="条件组"
                value={row.group || 1}
                onChange={(e) => onUpdateRow(index, { group: +e.target.value })}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    第 {n} 组
                  </option>
                ))}
              </select>
            )}
            <select
              value={row.column}
              onChange={(event) => onUpdateRow(index, { column: event.target.value })}
              aria-label="筛选字段"
              title={row.column}
              disabled={!availableColumns.length}
            >
              {!availableColumns.length && <option value="">暂无字段</option>}
              {row.column && !availableColumns.includes(row.column) && (
                <option value={row.column} disabled>
                  {row.column}
                </option>
              )}
              {availableColumns.map((column) => (
                <option value={column} key={column}>
                  {column}
                </option>
              ))}
            </select>
            <select
              value={row.operator}
              onChange={(event) => onUpdateRow(index, { operator: event.target.value })}
              aria-label="筛选条件"
            >
              {Object.entries(FILTER_OPERATOR_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            {filterNeedsValue(row.operator) ? (
              <input
                type={
                  /^date$/i.test(fields.find((f) => f.name === row.column)?.type) &&
                  !['contains', 'startsWith'].includes(row.operator)
                    ? 'date'
                    : 'text'
                }
                inputMode={
                  /int|decimal|real/i.test(fields.find((f) => f.name === row.column)?.type) ? 'decimal' : 'text'
                }
                value={row.value}
                aria-label="筛选值"
                placeholder="输入筛选值"
                onChange={(event) => onUpdateRow(index, { value: event.target.value })}
              />
            ) : (
              <span className="nx-filter-unary">不需要输入值</span>
            )}
            {multiple && (
              <button
                className="filter-row-remove"
                type="button"
                title="删除该条件"
                aria-label="删除该条件"
                onClick={() => onRemoveRow(index)}
              >
                <X weight="bold" />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="nx-filter-controls">
        <div className="table-data-filter-actions">
          <button type="button" className="apply-filter" disabled={!canApplyFilter} onClick={onApplyFilter}>
            <Check weight="bold" />
            应用筛选
          </button>
          <button type="button" className="filter-add-row" disabled={!availableColumns.length} onClick={onAddRow}>
            <Plus weight="bold" />
            添加条件
          </button>
          <button
            type="button"
            disabled={!canApplyFilter}
            onClick={() =>
              remember([{ filters: filterDraft, logic: filterLogic, groupLogic }, ...presets].slice(0, 10))
            }
          >
            保存条件
          </button>
          {!!presets.length && (
            <select
              aria-label="常用筛选"
              value=""
              onChange={(e) => (e.target.value === 'clear' ? remember([]) : onPreset(presets[+e.target.value]))}
            >
              <option value="" disabled>
                常用筛选
              </option>
              {presets.map((p, i) => (
                <option key={i} value={i}>
                  {p.filters
                    .map((f) => [f.column, FILTER_OPERATOR_LABELS[f.operator], f.value].join(' '))
                    .join('、')}
                </option>
              ))}
              <option value="clear">清空已保存条件</option>
            </select>
          )}
          {grouped && (
            <select aria-label="组间关系" value={groupLogic} onChange={(e) => onGroupLogic(e.target.value)}>
              <option value="AND">组间同时满足</option>
              <option value="OR">组间任意满足</option>
            </select>
          )}
          <button type="button" className="reset-filter" disabled={!canReset} onClick={onResetFilter}>
            清空筛选
          </button>
          <button
            type="button"
            className="filter-panel-close"
            onClick={onClose}
            title="收起筛选"
            aria-label="收起筛选"
          >
            <CaretUp weight="bold" />
          </button>
        </div>
        {multiple && (
          <div className="filter-logic-switch" role="group" aria-label="条件组合方式">
            <button
              type="button"
              aria-pressed={filterLogic === 'AND'}
              onClick={() => onChangeLogic('AND')}
              title="所有条件都满足时匹配"
            >
              {grouped ? '组内全部' : '满足全部'}
            </button>
            <button
              type="button"
              aria-pressed={filterLogic === 'OR'}
              onClick={() => onChangeLogic('OR')}
              title="任一条件满足时匹配"
            >
              {grouped ? '组内任一' : '满足任一'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
