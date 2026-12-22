import { useState, useRef, useEffect } from 'react'
import {
  Plus,
  Copy,
  Trash,
  ArrowUp,
  ArrowDown,
  SidebarSimple,
  MagnifyingGlass,
  CaretDown,
  FunnelSimple,
  DotsSixVertical,
  Key,
  X
} from '@phosphor-icons/react'
import {
  typesFor,
  newColumn,
  integer,
  sized,
  decimal,
  defaults,
  defaultText,
  same,
  byId
} from '../../shared/table-design'
import SearchableSelect from '../SearchableSelect'
import { QueryMenu } from '../query/QueryMenu'

const templates = [
  [
    '审计时间',
    [
      ['created_at', '创建时间'],
      ['updated_at', '更新时间']
    ]
  ],
  ['软删除', [['is_deleted', '删除标记']]],
  [
    '操作人',
    [
      ['created_by', '创建人'],
      ['updated_by', '更新人']
    ]
  ]
]
function preset(engine, name, comment) {
  const patch = name.endsWith('_at')
    ? { type: engine === 'SQLite' ? 'TEXT' : 'TIMESTAMP', mode: 'CURRENT_TIMESTAMP' }
    : name === 'is_deleted'
      ? { type: engine === 'SQLite' ? 'INTEGER' : 'SMALLINT', notNull: true, mode: 'number', defaultValue: '0' }
      : { type: engine === 'SQLite' ? 'INTEGER' : 'BIGINT' }
  return newColumn(engine, { name, comment, ...patch })
}
function TypePicker({ column: c, options, patch, engine }) {
  const list = options.some((o) => o.value === c.type)
    ? options
    : [{ value: c.type, label: c.type || '未声明类型' }, ...options]
  return (
    <SearchableSelect
      value={c.type}
      label="字段类型"
      options={list}
      placeholder="类型"
      portal
      menuWidth={210}
      onChange={(type) => {
        if (type === c.type) return
        patch({
          type,
          length: ['CHAR', 'VARCHAR', 'BINARY', 'VARBINARY'].includes(type) ? '255' : decimal(type) ? '10' : '',
          decimals: decimal(type) ? '2' : '',
          autoIncrement: c.autoIncrement && integer(type) && (engine !== 'SQLite' || type === 'INTEGER')
        })
      }}
    />
  )
}
function DefaultEditor({ column: c, patch, compact = false }) {
  return (
    <div className="nd-default" data-empty={c.mode === 'none'}>
      <div className="nd-choice">
        <select
          aria-label="默认值方式"
          disabled={c.autoIncrement}
          value={c.mode}
          onChange={(e) => {
            const mode = e.target.value
            patch({ mode, defaultValue: mode === 'number' ? '0' : '' })
          }}
        >
          {Object.entries(defaults).map(
            ([value, label]) =>
              (value !== 'original' || c.mode === 'original') && (
                <option key={value} value={value} disabled={value === 'null' && c.notNull}>
                  {compact && value === 'none' ? '无' : label}
                </option>
              )
          )}
        </select>
        <CaretDown aria-hidden="true" />
      </div>
      {['text', 'number', 'original'].includes(c.mode) && (
        <input
          aria-label="默认值"
          readOnly={c.mode === 'original'}
          placeholder={c.mode === 'text' ? '空字符串' : '数字'}
          value={c.defaultValue}
          onChange={(e) => patch({ defaultValue: e.target.value })}
        />
      )}
    </div>
  )
}
export default function Fields({
  d,
  base,
  engine,
  change,
  confirm,
  notify,
  problems,
  reviewName,
  focus,
  jump,
  addIndex,
  addFK
}) {
  const [selected, select] = useState(d.columns[0]?._id)
  const [search, setSearch] = useState('')
  const [show, setShow] = useState(false)
  const [menu, setMenu] = useState(null)
  const [changedOnly, setChangedOnly] = useState(false)
  const body = useRef(null)
  const drag = useRef()
  const options = typesFor(engine).map((value) => ({ value, label: value }))
  const field = byId(d.columns, selected) || d.columns[0]
  const pos = d.columns.indexOf(field)
  const changed = (c) => !same(c, base && byId(base.columns, c._id))
  const visible = d.columns.filter(
    (c) =>
      (!changedOnly || changed(c)) &&
      [c.name, c.type, c.comment].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  )
  const selectedVisible = visible.includes(field)
  const hasLength = d.columns.some((c) => sized(c.type))
  const decimals = d.columns.some((c) => decimal(c.type))
  useEffect(() => {
    if (!focus?.id) return
    setSearch('')
    setChangedOnly(false)
    select(focus.id)
    const frame = requestAnimationFrame(() => {
      const node = Array.from(body.current?.rows || []).find((n) => n.dataset.id === focus.id)
      node?.scrollIntoView({ block: 'nearest' })
      node?.querySelector('input')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focus])
  function patch(c, next) {
    const cols = d.columns.map((v) => (c === v ? { ...c, ...next } : v))
    const extra = {}
    if (next.name != null && d.tableName)
      extra.foreignKeys = d.foreignKeys.map((f) =>
        f.referencedTable === d.tableName
          ? { ...f, referencedColumns: f.referencedColumns.map((n) => (n === c.name && n ? next.name : n)) }
          : f
      )
    if (next.autoIncrement) {
      for (let i = 0; i < cols.length; i++) cols[i] = { ...cols[i], autoIncrement: cols[i]._id === c._id }
    }
    change({ columns: cols, ...extra })
  }
  function add(row = newColumn(engine), at = d.columns.length) {
    const columns = d.columns.slice()
    columns.splice(at, 0, row)
    change({ columns })
    jump('fields', row._id)
  }
  function duplicate(c) {
    let name = c.name + '_copy',
      n = 1
    while (d.columns.some((f) => f.name.toLowerCase() === name.toLowerCase())) name = c.name + '_copy' + ++n
    add(
      {
        ...c,
        _id: crypto.randomUUID(),
        name,
        primaryKey: false,
        pkOrder: 0,
        autoIncrement: false,
        ...(c.mode === 'original' ? { mode: 'none', defaultValue: '' } : {})
      },
      d.columns.indexOf(c) + 1
    )
  }
  function move(from, to) {
    if (from == null || from < 0 || to < 0 || to >= d.columns.length || from === to || search || changedOnly)
      return
    const columns = d.columns.slice()
    columns.splice(to, 0, ...columns.splice(from, 1))
    change({ columns })
    jump('fields', columns[to]._id)
  }
  const dependent = (c, f) =>
    f.columns.includes(c._id) ||
    (!!d.tableName && f.referencedTable === d.tableName && f.referencedColumns.includes(c.name))
  async function remove(c) {
    if (d.columns.length === 1) return
    const related = [...d.indexes, ...d.foreignKeys].filter((i) => dependent(c, i))
    if (
      !(await confirm({
        title: '移除字段「' + (c.name || '未命名') + '」？',
        message: related.length
          ? '同时移除关联索引或外键 · ' + related.map((i) => i.name || '未命名外键').join('、')
          : '保存前可通过撤销恢复字段。',
        detail: base && byId(base.columns, c._id) ? '提交后将删除该字段的全部数据。' : '',
        confirmLabel: '移除字段'
      }))
    )
      return
    change({
      columns: d.columns.filter((v) => v !== c),
      indexes: d.indexes.filter((i) => !related.includes(i)),
      foreignKeys: d.foreignKeys.filter((i) => !related.includes(i))
    })
    select((d.columns[d.columns.indexOf(c) - 1] || d.columns[1])._id)
  }
  function insertTemplate(i) {
    const list = templates[i][1]
      .filter(([name]) => !d.columns.some((c) => c.name.toLowerCase() === name))
      .map(([name, comment]) => preset(engine, name, comment))
    if (!list.length) return notify('info', '这些字段已存在')
    change({ columns: d.columns.concat(list) })
    jump('fields', list[0]._id)
  }
  function context(e, c) {
    e.preventDefault()
    select(c._id)
    const at = d.columns.indexOf(c)
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        ['编辑字段属性', () => setShow(true)],
        ['在上方插入', () => add(newColumn(engine), at)],
        ['在下方插入', () => add(newColumn(engine), at + 1)],
        ['复制字段', () => duplicate(c)],
        ['设为主键', () => patch(c, { primaryKey: true, notNull: true }), c.primaryKey],
        ['创建普通索引', () => addIndex(c)],
        ['创建唯一索引', () => addIndex(c, true)],
        ['创建外键', () => addFK(c)],
        ['移除字段', () => remove(c), d.columns.length === 1]
      ]
    })
  }
  const checkbox = (c, key, label, disabled, onChange) => (
    <input
      aria-label={label}
      title={label}
      type="checkbox"
      checked={c[key]}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  )
  return (
    <>
      <div className="nd-tools nd-field-tools">
        <div className="nd-tool-group">
          <button className="nd-add" onClick={() => add()}>
            <Plus />
            添加字段
          </button>
          <button disabled={!selectedVisible} onClick={() => duplicate(field)}>
            <Copy />
            复制
          </button>
          <button disabled={!selectedVisible || d.columns.length === 1} onClick={() => remove(field)}>
            <Trash />
            移除
          </button>
          <span className="nd-divider" />
          <button
            title="向上移动"
            disabled={pos <= 0 || !!search || changedOnly}
            onClick={() => move(pos, pos - 1)}
          >
            <ArrowUp />
          </button>
          <button
            title="向下移动"
            disabled={pos >= d.columns.length - 1 || !!search || changedOnly}
            onClick={() => move(pos, pos + 1)}
          >
            <ArrowDown />
          </button>
          <span className="nd-divider" />
          <div className="nd-choice">
            <select aria-label="插入字段模板" value="" onChange={(e) => insertTemplate(+e.target.value)}>
              <option value="" disabled>
                字段模板
              </option>
              {templates.map(([label], i) => (
                <option key={label} value={i}>
                  {label}
                </option>
              ))}
            </select>
            <CaretDown aria-hidden="true" />
          </div>
        </div>
        <div className="nd-tool-group nd-field-views">
          {base && (
            <button aria-pressed={changedOnly} onClick={() => setChangedOnly(!changedOnly)}>
              <FunnelSimple />
              仅看变更
            </button>
          )}
          <label className="nd-search">
            <MagnifyingGlass />
            <input
              aria-label="搜索字段"
              type="search"
              value={search}
              placeholder="搜索字段、类型或注释"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <span className="nd-divider" />
          <button aria-pressed={show} onClick={() => setShow(!show)}>
            <SidebarSimple />
            属性
          </button>
        </div>
      </div>
      <div className="nd-body">
        <div className="nd-scroll">
          <table className="nd-fields" style={{ '--nd-extra': (hasLength ? 96 : 0) + (decimals ? 68 : 0) + 'px' }}>
            <colgroup>
              <col className="nd-number-col" />
              <col className="nd-name-col" />
              <col className="nd-type-col" />
              {hasLength && <col style={{ width: 96 }} />}
              {decimals && <col style={{ width: 68 }} />}
              <col span={3} className="nd-flag-col" />
              <col className="nd-default-col" />
              <col />
            </colgroup>
            <thead>
              <tr>
                {[
                  '#',
                  '字段名称',
                  '类型',
                  ...(hasLength ? ['长度 / 精度'] : []),
                  ...(decimals ? ['小数'] : []),
                  '非空',
                  '主键',
                  '自增',
                  '默认值',
                  '注释'
                ].map((v) => (
                  <th scope="col" key={v}>
                    {v}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody ref={body}>
              {visible.map((c) => {
                const i = d.columns.indexOf(c),
                  issue = problems.find((p) => p.id === c._id)
                const update = (next) => patch(c, next)
                return (
                  <tr
                    key={c._id}
                    data-id={c._id}
                    aria-selected={field === c}
                    data-state={
                      issue ? 'error' : !base || !byId(base.columns, c._id) ? 'new' : changed(c) ? 'modified' : ''
                    }
                    title={issue?.text}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget) && !c.name.trim()) reviewName(c._id)
                    }}
                    onFocus={() => select(c._id)}
                    onClick={() => select(c._id)}
                    onContextMenu={(e) => context(e, c)}
                    onDragOver={(e) => {
                      if (drag.current != null) e.preventDefault()
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      move(drag.current, i)
                      drag.current = null
                    }}
                  >
                    <td>
                      <span
                        className="nd-move"
                        draggable={!search && !changedOnly}
                        onDragStart={(e) => {
                          drag.current = i
                          e.dataTransfer.setData('text/plain', String(i))
                        }}
                        onDragEnd={() => (drag.current = null)}
                      >
                        <DotsSixVertical />
                        {i + 1}
                      </span>
                    </td>
                    <td>
                      <div className="nd-name">
                        <input
                          aria-label="字段名称"
                          spellCheck={false}
                          aria-invalid={!!issue && (!c.name.trim() || issue.text.startsWith('字段名'))}
                          placeholder="字段名称"
                          value={c.name}
                          onChange={(e) => update({ name: e.target.value })}
                        />
                        {c.primaryKey && <Key weight="fill" aria-label="主键" />}
                      </div>
                    </td>
                    <td>
                      <TypePicker engine={engine} column={c} options={options} patch={update} />
                    </td>
                    {hasLength && (
                      <td>
                        {sized(c.type) ? (
                          <input
                            className="nd-size"
                            aria-label="长度或精度"
                            inputMode="numeric"
                            value={c.length}
                            onChange={(e) => update({ length: e.target.value })}
                          />
                        ) : (
                          <small>—</small>
                        )}
                      </td>
                    )}
                    {decimals && (
                      <td>
                        {decimal(c.type) ? (
                          <input
                            className="nd-size"
                            aria-label="小数位"
                            inputMode="numeric"
                            value={c.decimals}
                            onChange={(e) => update({ decimals: e.target.value })}
                          />
                        ) : (
                          <small>—</small>
                        )}
                      </td>
                    )}
                    <td>{checkbox(c, 'notNull', '非空', c.primaryKey, (v) => update({ notNull: v }))}</td>
                    <td>
                      {checkbox(c, 'primaryKey', '主键', false, (v) =>
                        update({
                          primaryKey: v,
                          pkOrder: v ? 1 + Math.max(0, ...d.columns.map((x) => x.pkOrder || 0)) : 0,
                          notNull: v || c.notNull,
                          autoIncrement: v && c.autoIncrement
                        })
                      )}
                    </td>
                    <td>
                      {checkbox(
                        c,
                        'autoIncrement',
                        '自增',
                        !integer(c.type) || (engine === 'SQLite' && c.type !== 'INTEGER'),
                        (v) =>
                          update(
                            v
                              ? {
                                  primaryKey: true,
                                  notNull: true,
                                  autoIncrement: true,
                                  mode: 'none',
                                  defaultValue: ''
                                }
                              : { autoIncrement: false }
                          )
                      )}
                    </td>
                    <td>
                      <DefaultEditor compact column={c} patch={update} />
                    </td>
                    <td>
                      <input
                        aria-label="字段注释"
                        value={c.comment}
                        placeholder="添加注释"
                        onChange={(e) => update({ comment: e.target.value })}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && <p className="nd-muted">没有符合条件的字段</p>}
        </div>
        {show && selectedVisible && (
          <aside className="nd-props">
            <div className="nd-line">
              <strong>字段属性</strong>
              <span className="nq-spacer" />
              <button title="收起" onClick={() => setShow(false)}>
                <X />
              </button>
            </div>
            <label>
              字段名称
              <input value={field.name} onChange={(e) => patch(field, { name: e.target.value })} />
            </label>
            <label>
              数据类型
              <TypePicker engine={engine} options={options} column={field} patch={(p) => patch(field, p)} />
            </label>
            <div>
              默认值
              <DefaultEditor column={field} patch={(p) => patch(field, p)} />
            </div>
            <label>
              注释
              <textarea
                rows={3}
                value={field.comment}
                onChange={(e) => patch(field, { comment: e.target.value })}
              />
            </label>
            <strong>关联对象</strong>
            {d.indexes
              .filter((i) => dependent(field, i))
              .map((i) => (
                <button key={i._id} onClick={() => jump('indexes', i._id)}>
                  {i.name || '未命名索引'}
                </button>
              ))}
            {d.foreignKeys
              .filter((i) => dependent(field, i))
              .map((i) => (
                <button key={i._id} onClick={() => jump('foreignKeys', i._id)}>
                  {i.name || '未命名外键'}
                </button>
              ))}
            <div className="nd-line">
              <button onClick={() => addIndex(field)}>＋ 索引</button>
              <button onClick={() => addFK(field)}>＋ 外键</button>
            </div>
            {base && byId(base.columns, field._id) && (
              <small>
                原字段 · {byId(base.columns, field._id).name} · {byId(base.columns, field._id).type}{' '}
                {defaultText(byId(base.columns, field._id))}
              </small>
            )}
          </aside>
        )}
      </div>
      {menu && <QueryMenu menu={menu} close={() => setMenu(null)} />}
    </>
  )
}
