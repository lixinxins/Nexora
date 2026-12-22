import { backend } from '@/services/backend'
import { useDeferredValue, useMemo, useRef, useState } from 'react'
import DataGrid from '../grid/DataGrid'
import {
  ChartPie,
  Table,
  Info,
  MagnifyingGlass,
  ArrowClockwise,
  DownloadSimple,
  DotsThree,
  Plus,
  Trash
} from '@phosphor-icons/react'
import { useToast } from '../../contexts/ToastContext'
import { useColumnResize } from './hooks/useColumnResize'
import { buildChanges, insertSql, tsv, uniqueColumns, valueText, sqlTarget, literal } from './utils/result-data'
import QueryResultChart from '../QueryResultChart'
import CellRenderer from './CellRenderer'

const api = backend.queries
function Plan({ item }) {
  const [raw, setRaw] = useState(false)
  const sqlite = item.sqlitePlan !== false
  const tree = (parent, depth = 0) =>
    item.rows
      .filter((row) => row[1] === parent)
      .map(([id, , , detail]) => (
        <div key={id} style={{ marginLeft: depth ? 20 : 0 }}>
          <p>
            <b data-state={/SCAN|TEMP B-TREE/.test(detail) ? 'partial' : 'success'}>
              {/SCAN/.test(detail) ? '扫描' : /INDEX/.test(detail) ? '索引' : '步骤'} {id}
            </b>{' '}
            {detail}
          </p>
          {id !== parent && tree(id, depth + 1)}
        </div>
      ))
  return (
    <div className="nq-log">
      {sqlite && <button onClick={() => setRaw(!raw)}>{raw ? '树状视图' : '原始计划'}</button>}
      {item.profile ? (
        <p>
          SQLite 只读实测 · {item.profile.count} 行 · {item.profile.durationMs} ms（不含传输）
        </p>
      ) : (
        <p>{item.plan === 'profile' ? '实测执行计划 · 已执行查询' : '预估计划 · 未实际执行目标 SQL'}</p>
      )}
      {!sqlite || raw ? <pre>{tsv([item.columns, ...item.rows])}</pre> : tree(0)}
    </div>
  )
}

function order(a, b) {
  if (a === b) return 0
  if (a == null) return -1
  if (b == null) return 1
  if (['number', 'bigint'].includes(typeof a) && ['number', 'bigint'].includes(typeof b)) return a < b ? -1 : 1
  return valueText(a).localeCompare(valueText(b), 'zh', { numeric: true })
}
const readReason = (item) =>
  item.pinned || item.snapshot
    ? '固定结果或历史快照，请重新查询后编辑'
    : !item.editable
      ? '仅支持含完整主键的单表 SELECT * 结果编辑'
      : ''

export default function QueryGrid(props) {
  if (props.item.plan) return <Plan item={props.item} />
  return <Grid {...props} />
}
function Grid({ item, q, copy, ask, context, setMenu }) {
  const { showToast } = useToast()
  const [tab, setTab] = useState('data')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState(-1)
  const [sort, setSort] = useState([])
  const [columns, setColumns] = useState(null)
  const [frozen, setFrozen] = useState(false)
  const [transposed, setTransposed] = useState(false)
  const [selected, setSelected] = useState(new Set())
  const [drafts, setDrafts] = useState(new Map())
  const names = useMemo(() => uniqueColumns(item.columns), [item.columns])
  const visible = columns || names.map((_, i) => i)
  const reason = q.readOnly ? '已开启只读模式' : readReason(item)
  const canEdit = !reason && !q.busy && !transposed
  const pending = drafts.size > 0
  const scroll = useRef(null)
  // 行文本缓存：按行对象复用，避免每次输入都重新转换全部单元格
  const lowerCache = useRef(new WeakMap())
  const lowerCells = (row) => {
    let cells = lowerCache.current.get(row)
    if (!cells) {
      cells = row.map((v) => valueText(v).toLowerCase())
      lowerCache.current.set(row, cells)
    }
    return cells
  }
  const deferredSearch = useDeferredValue(search)
  const indexes = useMemo(() => {
    const pattern = deferredSearch.toLowerCase()
    const result = []
    item.rows.forEach((row, index) => {
      if (!pattern) {
        result.push(index)
        return
      }
      const cells = filter < 0 ? lowerCells(row) : [lowerCells(row)[filter]]
      if (cells.some((v) => v.includes(pattern))) result.push(index)
    })
    if (sort.length)
      result.sort((a, b) => {
        for (const { col, dir } of sort) {
          const diff = order(item.rows[a][col], item.rows[b][col])
          if (diff) return dir * diff
        }
        return a - b
      })
    return [...drafts.keys()].filter((k) => k < 0).concat(result)
  }, [item.rows, deferredSearch, filter, sort, drafts])
  const rowAt = (i) => drafts.get(i)?.row ?? item.rows[i]
  const projected = (list) => list.map((i) => visible.map((c) => rowAt(i)[c]))
  const visibleNames = visible.map((c) => names[c])
  const chartRows = useMemo(() => (tab === 'chart' ? indexes.map((i) => rowAt(i)) : []), [indexes, tab])
  const sample = useMemo(
    () => item.rows.slice(0, 50).map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]]))),
    [item.rows, names]
  )
  const { columnWidthMap, handleColumnResizeStart, setCustomColumnWidths } = useColumnResize(names, sample)
  const width = (c) => columnWidthMap.get(names[c]) || 150
  const indexWidth = 48 + Math.max(0, String(indexes.length).length - 2) * 7
  function stage(next) {
    setDrafts(next)
    q.setPending(!!next.size)
  }
  function edit(index, col, viewOnly = false) {
    const row = rowAt(index)
    const value = row[col]
    const add = index < 0
    if (
      viewOnly ||
      !canEdit ||
      drafts.get(index)?.deleted ||
      (!add && item.fields[col].primary) ||
      value instanceof Uint8Array
    ) {
      return ask({
        type: 'view',
        title: names[col],
        value,
        context: item.fields?.[col]?.type || (item.fields?.[col]?.primary ? '主键' : '')
      })
    }
    void ask({ type: 'edit', title: names[col], value, initial: value == null ? '' : valueText(value), add }).then(
      (answer) => {
        if (!answer) return
        const next = row.slice()
        next[col] = answer.value
        const changes = new Map(drafts)
        if (!add && next.every((v, j) => v === item.rows[index][j])) changes.delete(index)
        else changes.set(index, { row: next, add })
        stage(changes)
      }
    )
  }
  function addRow() {
    const key = [...drafts.keys()].reduce((n, i) => Math.min(n, i), 0) - 1
    stage(new Map(drafts).set(key, { add: true, row: Array(names.length).fill(undefined) }))
    scroll.current?.scrollTo(0, 0)
  }
  function remove(ids) {
    const next = new Map(drafts)
    for (const i of ids) {
      if (i < 0 || next.get(i)?.deleted) next.delete(i)
      else next.set(i, { row: item.rows[i], deleted: true })
    }
    stage(next)
    setSelected(new Set())
  }
  async function submit(preview) {
    try {
      const options = buildChanges(item, drafts)
      const rendered = options.text.replace(/:v\d+\b/g, (key) => literal(options.params[key]))
      if (preview) return ask({ type: 'view', title: '待执行 SQL', value: rendered })
      const ok = await q.run({ ...options, context, preview: rendered })
      if (!ok) return
      stage(new Map())
      setSelected(new Set())
      q.update(item.key, { snapshot: true, editable: null })
      if (!(await q.refresh(item))) showToast('info', '已保留提交前快照，请刷新查看最新值')
    } catch (e) {
      showToast('error', e.message)
    }
  }
  function sortBy(col, multiple) {
    const old = sort.find((s) => s.col === col)
    const next = multiple ? sort.filter((s) => s.col !== col) : []
    if (old?.dir !== -1) next.push({ col, dir: old ? -1 : 1 })
    setSort(next)
  }
  function menu(e, items) {
    e.preventDefault()
    setMenu({ items, x: e.clientX, y: e.clientY })
  }
  function rowMenu(e, i, c) {
    const row = rowAt(i)
    const table = item.editable?.table
    const {quote, target, eq} = table ? sqlTarget(item.editable) : {}
    const record =
      table && item.fields.flatMap((f, j) => (f.primary ? [quote(f.name) + eq + literal(row[j])] : []))
    const assignments =
      table && item.fields.flatMap((f, j) => (!f.primary ? [quote(f.name) + ' = ' + literal(row[j])] : []))
    menu(e, [
      ['查看完整内容', () => edit(i, c, true)],
      ['复制单元格', () => copy(valueText(row[c]))],
      ['复制字段名称', () => copy(names[c])],
      ['复制整行', () => copy(tsv(projected([i])))],
      selected.size > 0 && ['复制选中行（含表头）', () => copy(tsv([visibleNames, ...projected([...selected])]))],
      table && ['复制为 INSERT', () => copy(insertSql(table, names, row, item.editable))],
      assignments?.length > 0 &&
        i >= 0 &&
        !item.fields.some((f, j) => f.primary && row[j] == null) && [
          '复制为 UPDATE',
          () =>
            copy(
              'UPDATE ' +
                target +
                ' SET ' +
                assignments.join(', ') +
                ' WHERE ' +
                record.join(' AND ') +
                ';'
            )
        ],
      [
        '按此字段筛选',
        () => {
          setFilter(c)
          setSelected(new Set())
          setSearch(valueText(row[c]))
        }
      ],
      canEdit && ['删除 / 恢复记录', () => remove([i])]
    ])
  }
  async function exportRows(all) {
    const rows = all ? item.rows : projected(selected.size ? [...selected] : indexes)
    if (!rows) return
    await ask({
      type: 'export',
      title: '导出查询结果',
      initial: item.label,
      table: item.editable?.table,
      rows,
      stream: all ? (consume) => q.load(item, consume) : null,
      cancelStream: all ? () => api.closeCursor(item.cursorId) : null,
      context: all
        ? '全部结果 · 忽略本地筛选和列隐藏，导出或中止后如需继续加载请重新查询。'
        : selected.size
          ? '已选记录 · 可见字段'
          : '当前已加载的筛选结果 · 可见字段',
      columns: all ? names : visibleNames
    })
  }
  const refresh = () =>
    item.kind === 'SELECT' && !item.pinned ? q.refresh(item) : q.run({ text: item.sql, from: item.from, context })
  function options(e) {
    menu(e, [
      ['查看原始 SQL', () => ask({ type: 'view', title: item.label, context: item.database, value: item.sql })],
      ['复制当前视图（含表头）', () => copy(tsv([visibleNames, ...projected(indexes)]))],
      item.cursorId && ['分批导出全部结果', () => exportRows(true), q.busy || pending],
      [
        '管理字段',
        async () => {
          const choice = await ask({ type: 'columns', title: '管理字段', names, visible })
          if (choice) setColumns(choice)
        }
      ],
      [frozen ? '取消冻结' : '冻结首列', () => setFrozen(!frozen)],
      ['自动列宽', () => setCustomColumnWidths({})],
      [transposed ? '返回表格' : '转置前 100 行', () => setTransposed(!transposed), pending],
      [
        '清除筛选与排序',
        () => {
          setSearch('')
          setSort([])
          setFilter(-1)
          setSelected(new Set())
        }
      ]
    ])
  }

  return (
    <>
      <div className="nq-tools">
        <div className="nq-switch">
          {[
            ['data', '数据', Table],
            ['chart', '图表', ChartPie],
            ['info', '信息', Info]
          ].map(([key, label, Icon]) => (
            <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)} disabled={pending}>
              <Icon />
              {label}
            </button>
          ))}
        </div>
        {tab === 'data' && (
          <>
            <select
              aria-label="筛选字段"
              value={filter}
              onChange={(e) => {
                setFilter(+e.target.value)
                setSelected(new Set())
              }}
            >
              <option value={-1}>全部字段</option>
              {names.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
            <label className="nq-search">
              <MagnifyingGlass />
              <input
                type="search"
                placeholder="筛选已加载的数据"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setSelected(new Set())
                }}
              />
            </label>
            {canEdit && (
              <>
                <button title="新增记录" onClick={addRow}>
                  <Plus />
                </button>
                <button title="删除选中记录" disabled={!selected.size} onClick={() => remove(selected)}>
                  <Trash />
                </button>
              </>
            )}
            <span className="nq-spacer" />
            <button
              onClick={refresh}
              disabled={pending || q.busy || item.database !== q.result.currentDatabase || item.write}
              title="重新查询"
            >
              <ArrowClockwise />
              刷新
            </button>
            <button onClick={() => exportRows(false)} disabled={pending || q.busy}>
              <DownloadSimple />
              导出
            </button>
            <button onClick={options} title="更多操作">
              <DotsThree weight="bold" />
            </button>
          </>
        )}
      </div>
      {pending && (
        <div className="nq-changes">
          <strong>{drafts.size} 条待修改</strong>
          <button disabled={q.busy} onClick={() => submit(true)}>
            预览 SQL
          </button>
          <button
            disabled={q.busy}
            onClick={() => {
              stage(new Map())
              setSelected(new Set())
            }}
          >
            全部撤销
          </button>
          <button disabled={q.busy} className="nq-primary" onClick={() => submit(false)}>
            保存修改
          </button>
        </div>
      )}
      {tab === 'chart' ? (
        <QueryResultChart columns={names} rows={chartRows} />
      ) : tab === 'info' ? (
        <div className="query-result-info">
          {[
            ['来源', item.database || '默认库'],
            ['已加载', item.rows.length + (item.truncated ? ' +' : '')],
            ['字段数', names.length],
            ['执行时间', item.durationMs + ' ms'],
            ['编辑状态', reason || '可编辑'],
            ['原始语句', item.sql]
          ].map(([k, v]) => (
            <dl key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </dl>
          ))}
        </div>
      ) : transposed ? (
        <div className="nq-scroll">
          <table>
            <tbody>
              {visible.map((c) => (
                <tr key={c}>
                  <th>{names[c]}</th>
                  {indexes.slice(0, 100).map((i) => (
                    <td key={i} onDoubleClick={() => edit(i, c, true)}>
                      <CellRenderer value={rowAt(i)[c]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <DataGrid
          scroll={scroll}
          names={names}
          visible={visible}
          indexes={indexes}
          rowAt={rowAt}
          width={width}
          resize={handleColumnResizeStart}
          indexWidth={indexWidth}
          fill
          frozen={frozen}
          fit={(c) =>
            setCustomColumnWidths((prev) => {
              const next = { ...prev }
              delete next[names[c]]
              return next
            })
          }
          selected={selected}
          onSelectAll={(yes) => setSelected(new Set(yes ? indexes : []))}
          onSelect={(i, yes) => {
            const next = new Set(selected)
            if (yes) next.add(i)
            else next.delete(i)
            setSelected(next)
          }}
          drafts={drafts}
          edit={edit}
          rowMenu={rowMenu}
          sort={sort}
          sortBy={sortBy}
          empty={search ? '已加载数据中没有匹配的记录' : '查询成功，未返回记录'}
        />
      )}
      <footer className="nq-foot">
        <span>
          已加载 {item.rows.length}
          {item.truncated ? '+' : ''} 行
        </span>
        <span>{visible.length} 列</span>
        {search && <span>匹配 {indexes.length} 行</span>}
        {selected.size > 0 && <span>选中 {selected.size} 行</span>}
        {item.cursorId && (
          <button onClick={() => q.load(item)} disabled={q.busy || pending}>
            加载更多
          </button>
        )}
        <span className="nq-spacer" />
        <span title={reason}>{item.snapshot ? '历史快照' : reason ? '只读' : '可编辑'}</span>
        <span>{item.durationMs} ms</span>
      </footer>
    </>
  )
}
