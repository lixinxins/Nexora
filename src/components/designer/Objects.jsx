import { isMock } from '@/services/backend'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocus } from '../../hooks/useDialogRequest'
import { useOverlayDismiss } from '../../hooks/useOverlayDismiss'
import { useOverlayLock } from '../../stores/useOverlayStore'
import {
  DotsThree,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  Plus,
  Trash,
  X,
  CaretDown,
  MagnifyingGlass,
  FunnelSimple,
  WarningCircle
} from '@phosphor-icons/react'
import { engines, collations, byId, rules, same } from '../../shared/table-design'
import { isMysqlFamily } from '../../shared/engine-capabilities'
import SearchableSelect from '../SearchableSelect'

export function Options({ d, change, engine, info, rename, nameError, reviewName }) {
  return (
    <div className="nd-scroll nd-options">
      <h3>表属性</h3>
      <label>
        表名称
        <input
          value={d.tableName}
          aria-invalid={!!nameError}
          title={nameError}
          onChange={(e) => rename(e.target.value)}
          onBlur={() => reviewName('table')}
          placeholder="请输入表名"
        />
      </label>
      <label>
        表注释
        <textarea rows={3} value={d.tableComment} onChange={(e) => change({ tableComment: e.target.value })} />
      </label>
      {isMysqlFamily(engine) && (
        <>
          <label>
            存储引擎
            <select value={d.tableEngine} onChange={(e) => change({ tableEngine: e.target.value })}>
              {[...new Set([d.tableEngine, ...engines])].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            字符集
            <select
              value={d.tableCharset}
              onChange={(e) =>
                change({ tableCharset: e.target.value, tableCollation: collations[e.target.value][0] })
              }
            >
              {[...new Set([d.tableCharset, ...Object.keys(collations)])].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            排序规则
            <select value={d.tableCollation} onChange={(e) => change({ tableCollation: e.target.value })}>
              {[...new Set([d.tableCollation, ...(collations[d.tableCharset] || [])])].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {isMock && <p>表注释、字段注释和存储选项保存在本次模拟会话中。</p>}
      {!!info.triggers?.length && (
        <>
          <h3>已有触发器</h3>
          {info.triggers.map((s, i) => (
            <pre key={i}>{s}</pre>
          ))}
        </>
      )}
    </div>
  )
}
const descriptions = {
  RESTRICT: '限制操作',
  CASCADE: '级联',
  'SET NULL': '设为空值',
  'NO ACTION': '不联动',
  'SET DEFAULT': '设为默认值'
}
function Choice({ label, value, onChange, children }) {
  return (
    <div className="nd-choice">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
      <CaretDown />
    </div>
  )
}
function Rule({ label, value, onChange }) {
  return (
    <Choice label={label} value={value} onChange={onChange}>
      {rules.map((rule) => (
        <option key={rule} value={rule}>
          {descriptions[rule]} · {rule}
        </option>
      ))}
    </Choice>
  )
}

function Picker({ value, values, onChange, placeholder, disabled = false }) {
  const choices = new Map()
  for (const entry of values) if (entry.value) choices.set(entry.value, entry)
  if (value && !choices.has(value)) choices.set(value, { label: value, value })
  return (
    <SearchableSelect
      portal
      menuWidth={245}
      label={placeholder}
      disabled={disabled}
      value={value}
      options={[...choices.values()]}
      placeholder={placeholder}
      onChange={onChange}
    />
  )
}

function fieldOption(c, local = true) {
  return { value: local ? c._id : c.name, label: c.name + ' · ' + c.type, keywords: c.comment || '' }
}
function ordered(values, from, to) {
  const next = values.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
function OrderControls({ position, total, move, remove, label }) {
  return (
    <div className="nd-order">
      {total > 1 && (
        <>
          <button title="上移" aria-label={'上移' + label} disabled={!position} onClick={() => move(position - 1)}>
            <ArrowUp />
          </button>
          <button
            title="下移"
            aria-label={'下移' + label}
            disabled={position === total - 1}
            onClick={() => move(position + 1)}
          >
            <ArrowDown />
          </button>
        </>
      )}
      {remove && (
        <button title={'移除' + label} onClick={remove}>
          <X />
        </button>
      )}
    </div>
  )
}

function withIndexName(d, item) {
  if (!item.autoName) return item
  const prefix = item.type === 'UNIQUE' ? 'uk_' : 'idx_'
  const fields = item.columns.map((id) => byId(d.columns, id)?.name)
  return { ...item, name: fields.length ? prefix + [d.tableName, ...fields].filter(Boolean).join('_') : '' }
}

function IndexEditor({ d, item, update, searchRef }) {
  const [search, setSearch] = useState('')
  const options = d.columns.filter(
    (c) => c.name && [c.name, c.type, c.comment].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  )
  function set(columns) {
    update({ columns, desc: item.desc.filter((id) => columns.includes(id)) })
  }
  function remove(id) {
    set(item.columns.filter((key) => key !== id))
  }
  return (
    <div className="nd-index-editor">
      <div className="nd-field-bank">
        <label className="nd-search">
          <MagnifyingGlass />
          <input
            type="search"
            ref={searchRef}
            placeholder="搜索可选字段"
            aria-label="搜索可选字段"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="nd-field-options">
          {options.map((c) => {
            const checked = item.columns.includes(c._id)
            return (
              <label key={c._id} title={c.name}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => (checked ? remove(c._id) : set([...item.columns, c._id]))}
                />
                <span>{c.name}</span>
                <small>{c.type}</small>
              </label>
            )
          })}
          {!options.length && <p>{search ? '未找到匹配字段' : '请先在字段页填写字段名'}</p>}
        </div>
      </div>
      <div className="nd-index-order">
        <h4>已选字段 · {item.columns.length}</h4>
        <div className="nd-parts">
          {!item.columns.length && <p>按索引顺序勾选字段，可上下调整顺序。</p>}
          {item.columns.map((id, i) => {
            const field = byId(d.columns, id)
            const descending = item.desc.includes(id)
            return (
              <div className="nd-index-part" key={id || i}>
                <span className="nd-ordinal">{i + 1}</span>
                <strong title={field?.name}>{field?.name || '表达式索引'}</strong>
                <button
                  className="nd-direction"
                  title="切换排序方向"
                  aria-label={(field?.name || '字段') + (descending ? ' 降序' : ' 升序')}
                  onClick={() =>
                    update({ desc: descending ? item.desc.filter((k) => k !== id) : [...item.desc, id] })
                  }
                >
                  {descending ? (
                    <>
                      <ArrowDown />
                      降序
                    </>
                  ) : (
                    <>
                      <ArrowUp />
                      升序
                    </>
                  )}
                </button>
                <OrderControls
                  label="索引字段"
                  position={i}
                  total={item.columns.length}
                  move={(to) => set(ordered(item.columns, i, to))}
                  remove={() => remove(id)}
                />
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function TablePicker({ d, targets, item, update }) {
  return (
    <Picker
      value={item.referencedTable}
      placeholder="选择引用表"
      values={targets.map((t) => ({ value: t.name, label: t.name + (t.name === d.tableName ? ' · 当前表' : '') }))}
      onChange={(name) => {
        if (name !== item.referencedTable)
          update({ referencedTable: name, referencedColumns: item.columns.map(() => '') })
      }}
    />
  )
}

function ForeignEditor({ d, item, update, targets }) {
  const remote = item.referencedTable && targets.find((t) => t.name === item.referencedTable)
  const count = item.columns.length
  const tail = useRef(null)
  const previous = useRef(count)
  useLayoutEffect(() => {
    if (count > previous.current) tail.current?.querySelector('input')?.focus()
    previous.current = count
  }, [count])
  function pick(key, i, value) {
    update({ [key]: item[key].map((old, k) => (i === k ? value : old)) })
  }
  const canAdd =
    remote &&
    count < Math.min(d.columns.filter((c) => c.name).length, remote.columns?.filter((c) => c.name).length || 0) &&
    item.columns.every(Boolean) &&
    item.referencedColumns.every(Boolean)
  return (
    <>
      <div className="nd-target-table">
        引用表
        <TablePicker {...{ d, targets, item, update }} />
      </div>
      <div className="nd-key-fields">
        <h4>
          字段映射 <span>{count}</span>
          <button
            className="nd-add-pair"
            disabled={!canAdd}
            title={canAdd ? '添加另一对字段' : '先完成当前映射，并确保两侧都有可选字段'}
            onClick={() =>
              update({ columns: [...item.columns, ''], referencedColumns: [...item.referencedColumns, ''] })
            }
          >
            <Plus />
            添加映射
          </button>
        </h4>
        <div className="nd-map-head">
          <span>本表字段</span>
          <span>引用字段</span>
        </div>
        {item.columns.map((id, i) => {
          const target = item.referencedColumns[i]
          return (
            <div className="nd-mapping" key={i} ref={i === count - 1 ? tail : null}>
              {count > 1 && (
                <div className="nd-map-position">
                  <span>第 {i + 1} 组</span>
                  <OrderControls
                    label="映射"
                    position={i}
                    total={count}
                    move={(to) =>
                      update({
                        columns: ordered(item.columns, i, to),
                        referencedColumns: ordered(item.referencedColumns, i, to)
                      })
                    }
                    remove={() =>
                      update({
                        columns: item.columns.filter((_, k) => k !== i),
                        referencedColumns: item.referencedColumns.filter((_, k) => k !== i)
                      })
                    }
                  />
                </div>
              )}
              <div className="nd-map-pickers">
                <Picker
                  placeholder="选择本表字段"
                  value={id}
                  values={d.columns
                    .filter((c) => c.name && (c._id === id || !item.columns.includes(c._id)))
                    .map((c) => fieldOption(c))}
                  onChange={(v) => pick('columns', i, v)}
                />
                <ArrowRight aria-hidden="true" />
                <Picker
                  placeholder={remote ? '选择引用字段' : '先选择引用表'}
                  disabled={!remote}
                  value={target}
                  values={(remote?.columns || [])
                    .filter((c) => c.name === target || !item.referencedColumns.includes(c.name))
                    .map((c) => fieldOption(c, false))}
                  onChange={(v) => pick('referencedColumns', i, v)}
                />
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

function FieldDialog({ idx, d, item, targets, close, apply }) {
  const [draft, setDraft] = useState(item)
  const initial = useRef(null)
  const backdrop = useRef(null)
  useOverlayLock()
  useOverlayDismiss(backdrop, close)
  useDialogFocus(initial, close)
  const title = idx ? '编辑索引字段' : '编辑外键映射'
  const valid =
    draft.columns.length &&
    draft.columns.every(Boolean) &&
    (idx ||
      (draft.referencedTable &&
        draft.referencedColumns.length === draft.columns.length &&
        draft.referencedColumns.every(Boolean)))
  const props = { d, item: draft, update: (patch) => setDraft((prev) => ({ ...prev, ...patch })) }
  return createPortal(
    <div className="confirm-dialog-backdrop nd-overlay nd-key-overlay" ref={backdrop} onKeyDown={(e) => e.stopPropagation()}>
      <div className="nx-q nx-q-dialog nd-key-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <strong>{title}</strong>
          <span title={item.name}>{item.name || d.tableName}</span>
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <section>
          {idx ? <IndexEditor {...props} searchRef={initial} /> : <ForeignEditor {...props} targets={targets} />}
        </section>
        <footer>
          {!valid && <span>{idx ? '至少选择一个字段' : '请选择引用表并补全字段映射'}</span>}
          <button ref={idx ? null : initial} onClick={close}>
            取消
          </button>
          <button className="nq-primary" disabled={!valid} onClick={() => apply(draft)}>
            确定
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}

function summary(d, item, idx) {
  const fields = item.columns.map((id) => {
    const column = byId(d.columns, id)
    return (column?.name || (idx ? '表达式' : '待选择')) + (idx ? (item.desc.includes(id) ? ' ↓' : ' ↑') : '')
  })
  const referenced = idx ? [] : item.referencedColumns.map((name) => name || '待选择')
  return {
    item,
    fields,
    referenced,
    search: [item.name, ...fields, ...referenced, idx ? indexLabel(item) : item.referencedTable]
      .join(' ')
      .toLowerCase()
  }
}
function indexLabel(item) {
  return item.implicit ? '唯一约束' : item.type === 'UNIQUE' ? '唯一索引' : '普通索引'
}

function FieldCell({ label, fields, edit }) {
  const text = fields.join(', ')
  return (
    <td>
      <button
        className="nd-field-cell"
        aria-label={'编辑' + label + (text ? '，' + text : '')}
        aria-haspopup="dialog"
        title={text || '选择' + label}
        onClick={edit}
      >
        <span>{text || '选择字段'}</span>
        <DotsThree weight="bold" />
      </button>
    </td>
  )
}

function Row({ entry, index, idx, d, targets, active, select, changed, problem, edit, update, review }) {
  const { item, fields, referenced } = entry
  const label = idx ? '索引' : '外键'
  return (
    <tr
      aria-selected={active}
      data-id={item._id}
      data-state={problem ? 'error' : changed ? 'modified' : undefined}
      onFocus={select}
      onClick={select}
      onBlur={(e) => {
        if (
          e.relatedTarget &&
          !e.currentTarget.contains(e.relatedTarget) &&
          !e.relatedTarget.closest?.('.nd-key-dialog')
        )
          review()
      }}
    >
      <td title={problem?.text || (changed ? '有修改' : undefined)}>
        {problem ? <WarningCircle className="nd-error" aria-label={problem.text} /> : index + 1}
      </td>
      <td>
        <input
          aria-label={label + '名称'}
          value={item.name}
          spellCheck={false}
          disabled={!!item.implicit}
          title={item.implicit ? '唯一约束，名称由数据库管理' : item.name}
          placeholder={idx ? '选择字段后自动命名' : item.unnamed ? '未命名外键' : '输入外键名称'}
          onChange={(e) => update({ name: e.target.value, ...(idx ? { autoName: false } : {}) })}
        />
      </td>
      <FieldCell label={idx ? '索引字段' : '本表字段'} fields={fields} edit={edit} />
      {idx ? (
        <td>
          {item.implicit ? (
            <span className="nd-implicit">唯一约束</span>
          ) : (
            <Choice label="索引类型" value={item.type} onChange={(type) => update({ type })}>
              <option value="INDEX">普通索引</option>
              <option value="UNIQUE">唯一索引</option>
            </Choice>
          )}
        </td>
      ) : (
        <>
          <td>
            <TablePicker {...{ d, targets, item, update }} />
          </td>
          <FieldCell label="引用字段" fields={referenced} edit={edit} />
          <td>
            <Rule label="删除时" value={item.onDelete} onChange={(onDelete) => update({ onDelete })} />
          </td>
          <td>
            <Rule label="更新时" value={item.onUpdate} onChange={(onUpdate) => update({ onUpdate })} />
          </td>
        </>
      )}
    </tr>
  )
}

export function Objects({ tab, d, base, change, focus, tables, confirm, addIndex, addFK, problems, reviewName }) {
  const idx = tab === 'indexes',
    label = idx ? '索引' : '外键'
  const targets = idx
    ? []
    : [...tables.filter((t) => t.name !== d.tableName), { name: d.tableName, columns: d.columns }]
  const [editing, setEditing] = useState(null)
  const list = d[tab]
  const [selected, setSelected] = useState(focus?.id)
  const [search, setSearch] = useState('')
  const [onlyChanges, setOnlyChanges] = useState(false)
  const root = useRef(null)
  const autoFocus = useRef(false)
  const changed = (item) => !same(item, byId(base?.[tab] || [], item._id))
  const query = search.trim().toLowerCase()
  const entries = list
    .map((item) => summary(d, item, idx))
    .filter((entry) => (!onlyChanges || changed(entry.item)) && entry.search.includes(query))
  const current = entries.find((e) => e.item._id === selected)?.item || entries[0]?.item
  const issue = problems.find((p) => p.id === current?._id)
  const clear = () => {
    setSearch('')
    setOnlyChanges(false)
  }
  useLayoutEffect(() => {
    if (!focus?.id) return
    clear()
    setSelected(focus.id)
    autoFocus.current = true
  }, [focus])
  useLayoutEffect(() => {
    if (!current) return
    const listNode = root.current
    const row = Array.from(listNode.children).find((n) => n.dataset.id === current._id)
    if (row) row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (autoFocus.current && focus?.id === current._id) {
      autoFocus.current = false
      listNode.closest('.nd-key-scroll').scrollLeft = 0
      const control = row?.querySelector('input')
      if (control?.disabled) row?.querySelector('button')?.focus({ preventScroll: true })
      else {
        control?.focus({ preventScroll: true })
        control?.select()
      }
    }
  }, [current?._id, focus])
  function update(item, patch) {
    const draft = { ...item, ...patch }
    const next = idx ? withIndexName(d, draft) : draft
    if (query && !summary(d, next, idx).search.includes(query)) setSearch('')
    setSelected(item._id)
    change({ [tab]: list.map((o) => (o === item ? next : o)) })
  }
  async function remove() {
    const ok = await confirm({
      title: '移除' + label + '？',
      message: current.name || '未命名' + label,
      detail: current.implicit ? '保存后将解除这些字段的唯一约束。' : '保存表结构后生效，保存前可撤销。',
      confirmLabel: '移除' + label
    })
    if (!ok) return
    const i = entries.findIndex((e) => e.item === current)
    setSelected((entries[i + 1] || entries[i - 1])?.item._id)
    change({ [tab]: list.filter((item) => item !== current) })
  }

  function keys(e) {
    if (e.target.matches('select,[role="combobox"]') || e.nativeEvent.isComposing) return
    const arrow = ['ArrowDown', 'ArrowUp'].includes(e.key)
    if (!arrow && (!['Home', 'End'].includes(e.key) || e.target.matches('input'))) return
    const i = entries.findIndex((v) => v.item === current)
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? entries.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1)
    if (!entries[next]) return
    e.preventDefault()
    const row = root.current.rows[next]
    const cell = row.cells[e.target.closest('td').cellIndex]
    const control = cell.querySelector('button,input:enabled') || row.querySelector('button')
    control.focus()
    control.select?.()
  }
  const add = () => (idx ? addIndex() : addFK())
  const columns = idx
    ? ['索引名称', '字段', '索引类型']
    : ['外键名称', '本表字段', '引用表', '引用字段', '删除时', '更新时']
  return (
    <>
      <div className="nd-tools nd-object-tools">
        <div className="nd-tool-group">
          <button className="nd-add" onClick={add}>
            <Plus />
            添加{label}
          </button>
          <button disabled={!current} onClick={remove}>
            <Trash />
            移除{label}
          </button>
        </div>
        <span className="nd-object-count">
          {entries.length === list.length
            ? '共 ' + list.length + ' 个' + label
            : '匹配 ' + entries.length + ' / ' + list.length}
        </span>
        <div className="nd-tool-group nd-field-views">
          {base && (
            <button aria-pressed={onlyChanges} onClick={() => setOnlyChanges(!onlyChanges)}>
              <FunnelSimple />
              仅看变更
            </button>
          )}
          <label className="nd-search">
            <MagnifyingGlass />
            <input
              type="search"
              aria-label={'搜索' + label}
              placeholder={idx ? '搜索索引名或字段' : '搜索外键、表或字段'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
      </div>
      <div className="nd-scroll nd-key-scroll">
        <table className="nd-fields nd-key-grid" data-kind={tab} aria-label={label + '列表'}>
          <colgroup>
            <col className="nd-number-col" />
            <col className="nd-name-col" />
            {idx ? (
              <>
                <col />
                <col className="nd-index-type" />
              </>
            ) : (
              <>
                <col />
                <col />
                <col />
                <col className="nd-rule-col" />
                <col className="nd-rule-col" />
              </>
            )}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">#</th>
              {columns.map((c) => (
                <th key={c} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={root} onKeyDown={keys}>
            {entries.map((entry, index) => {
              const item = entry.item
              return (
                <Row
                  key={item._id}
                  {...{ entry, index, idx, d, targets }}
                  active={item === current}
                  select={() => setSelected(item._id)}
                  changed={changed(item)}
                  problem={problems.find((p) => p.id === item._id)}
                  edit={() => {
                    setSelected(item._id)
                    setEditing(item._id)
                  }}
                  update={(patch) => update(item, patch)}
                  review={() => {
                    if (focus?.creating && focus.id === item._id) reviewName(item._id)
                  }}
                />
              )
            })}
          </tbody>
        </table>
        {!list.length ? (
          <button className="nd-new-key" onClick={add}>
            <Plus />
            添加第一个{label}
          </button>
        ) : (
          !current && (
            <div className="nd-no-match">
              没有匹配的{label}
              <button onClick={clear}>显示全部</button>
            </div>
          )
        )}
      </div>
      {issue && (
        <div className="nd-key-message nd-error">
          <WarningCircle />
          {issue.text}
        </div>
      )}
      {current?.onDelete === 'CASCADE' && (
        <div className="nd-key-message">
          <WarningCircle />
          级联删除已开启，删除引用表记录时，本表关联记录也会被删除。
        </div>
      )}
      {current && editing === current._id && (
        <FieldDialog
          idx={idx}
          d={d}
          item={current}
          targets={targets}
          close={() => setEditing(null)}
          apply={(draft) => {
            update(current, draft)
            setEditing(null)
          }}
        />
      )}
    </>
  )
}
