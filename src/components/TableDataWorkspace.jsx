import { useCommands } from './layout/commands'
import { useState, useRef, useMemo, useEffect, useLayoutEffect } from 'react'
import {
  Database,
  Plus,
  Copy,
  Trash,
  Check,
  ArrowCounterClockwise,
  ArrowsClockwise,
  Funnel,
  SortAscending,
  DownloadSimple,
  DotsThree,
  Table,
  SidebarSimple,
  MagnifyingGlass,
  ArrowSquareOut,
  PencilSimple,
  Columns,
  X
} from '@phosphor-icons/react'
import { usePreference, getPreference } from '../stores/usePreferences'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useTableDataTabsStore } from '../stores/tabs/useTableDataTabs'
import { useQueryTabsStore } from '../stores/tabs/useQueryTabs'
import { useDialogStore } from '../stores/useDialogStore'
import { useDialogRequest } from '../hooks/useDialogRequest'
import { useToast } from '../contexts/ToastContext'
import { useConfirmDialog } from './ConfirmDialog'
import { hasOpenOverlay } from '../stores/useOverlayStore'
import { backend } from '@/services/backend'
import { QueryMenu } from './query/QueryMenu'
import CellRenderer from './query/CellRenderer'
import { literal, identifier, insertSql, serialize } from './query/utils/result-data'
import DataGrid from './grid/DataGrid'
import TableDialogs from './grid/TableDialogs'
import { Filters, TablePager, RecordDetails } from './grid/TableControls'
import { useTablePage } from './grid/useTablePage'
import { TableProgress, useTextMatches } from './grid/TextLoading'
import { inputKind, defaultValue, textOf } from './grid/values'
import { useTableLayout } from './grid/useTableLayout'
import { useTableSelection } from './grid/useTableSelection'

const orderAmounts = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const states = new Map([
  ['已完成', 'done'],
  ['处理中', 'progress'],
  ['待付款', 'waiting']
])
const emptyFilters = { filters: [], logic: 'AND', groupLogic: 'AND' }
export default function TableDataWorkspace(props) {
  const { active, table, database, onDesignTable } = props
  const live = useConnectionStore((s) => s.connections.find((c) => c.id === props.connection.id))
  const connection = live || { ...props.connection, open: false }
  const nativeCommand = connection.queryDriver && ['MongoDB', 'Redis'].includes(connection.engine)
  const readOnlyGrid = table.isView || connection.queryDriver
  const { showToast } = useToast()
  const { confirm, confirmDialog } = useConfirmDialog()
  const { request, ask, finish } = useDialogRequest(null)
  const [menu, setMenu] = useState(null)
  const [search, setSearch] = useState('')
  const [column, setColumn] = useState('')
  const [scope, setScope] = useState('page')
  const [details, setDetails] = useState('off')
  const [expanded, setExpanded] = useState(false)
  const [filters, setFilters] = useState(props.initialFilter || emptyFilters)
  const [sortOpen, setSortOpen] = useState(false)
  const [sortDraft, setSortDraft] = useState([])
  const [interacting, setInteracting] = useState(false)
  const scroll = useRef(null)
  const file = useRef(null)
  const searchBox = useRef(null)
  const model = useTablePage({
    ...props,
    connection,
    ask,
    request: request || confirmDialog,
    paused: !!menu || expanded || sortOpen || interacting
  })
  const { page, cell, drafts, canEdit, canInsert, editable, dirty, busy, reason, applyCells, stage, navigate } =
    model
  useCommands(active, {
    save: () => dirty && canInsert && !busy && model.save(),
    refresh: () => !busy && connection.open && navigate({})
  })
  const layout = useTableLayout(page)
  const { names, visible } = layout
  const { fields, sort, filter } = page
  const showNumbers = usePreference('rowNumbers')
  const striped = usePreference('striped')
  const nullDisplay = usePreference('nullDisplay')
  const dateFormat = usePreference('dateFormat')
  const doubleClick = usePreference('editOnDoubleClick')
  const preview = connection.previewTable === table.name && database.name === connection.defaultDatabase
  const context = [connection.name, database.name, table.schemaName, table.name].filter(Boolean).join(' / ')
  const matchColumn = scope === 'all' ? page.search?.column : column
  const term = (scope === 'page' ? search : page.search?.value || '').trim().toLowerCase()
  const matches = useTextMatches(page, scope === 'page' ? term : '', column, model.setError)
  const indexes = useMemo(() => {
    const selected = names.indexOf(column)
    const found = page.rows.flatMap((row, i) =>
      scope !== 'page' ||
      !term || matches.rows.has(i) ||
      row.some((v, c) => (selected < 0 || selected === c) && v?.deferred !== 'text' && textOf(v).toLowerCase().includes(term))
        ? [i]
        : []
    )
    return [...drafts.keys()]
      .filter((i) => i < 0)
      .reverse()
      .concat(found)
  }, [scope, term, column, page.rows, names, drafts, matches.rows])
  useEffect(() => {
    if (page.token && column && !names.includes(column)) {
      setColumn('')
      setSearch('')
    }
  }, [page.token, column, names])
  const warn = (e) => showToast('error', e.message || String(e))
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast('success', '已复制')
    } catch {
      warn('无法写入剪贴板')
    }
  }
  const sel = useTableSelection(model, layout, indexes, scroll, copy, edit, active)
  const { ids, row, col, checked, editing } = sel
  const disabled = busy || !page.token || !connection.open
  const view = (title, value, note = context) => ask({ type: 'view', title, value, context: note })
  const showSql = () => view('当前查询语句', page.sql)
  useLayoutEffect(() => {
    sel.clear()
    setMenu(null)
    if (scroll.current) scroll.current.scrollTop = 0
  }, [page.token, term, column])
  useEffect(() => {
    if (!active) {
      setMenu(null)
      setInteracting(false)
    }
  }, [active])
  useEffect(() => {
    if (!active) return
    const key = (e) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'f' &&
        !hasOpenOverlay()
      ) {
        e.preventDefault()
        searchBox.current?.focus()
        searchBox.current?.select()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [active])
  const rowAt = (i) => (drafts.has(i) ? names.map((_, c) => cell(i, c)) : page.rows[i])
  const options = (e, items) => {
    e.preventDefault()
    const { clientX: x, clientY: y } = e
    function open(entries, parent) {
      const actions = entries.filter(Boolean).map(([title, action, off]) => {
        if (Array.isArray(action)) return [title + '　›', () => open(action, () => open(entries, parent)), off]
        return [
          title,
          async () => {
            try {
              await action()
            } catch (error) {
              warn(error)
            }
          },
          off
        ]
      })
      if (parent) actions.unshift(['‹　返回上一级', parent])
      setMenu({ x, y, items: actions })
    }
    open(items)
  }
  async function resolved(i, c) {
    return cell(i, c)?.deferred ? (await model.materialize([i], [c]))[0][0] : cell(i, c)
  }
  function textSource(i, c) {
    const value = cell(i, c)
    return value?.deferred === 'text' ? { token: page.token, i, c } : null
  }
  async function inspect(i, c) {
    const source = textSource(i, c)
    if (source || (typeof cell(i, c) === 'string' && cell(i, c).length > 16384))
      return ask({ type: 'cell', title: '查看字段', readOnly: true, field: fields[c], source, value: cell(i, c) })
    try {
      const v = await resolved(i, c)
      await view(names[c], v?.useDefault || v === undefined ? '默认值' : v, fields[c].hint)
    } catch (e) {
      warn(e)
    }
  }
  async function edit(i, c, dialog = false, targets = [i]) {
    if (!canEdit(i, c)) return inspect(i, c)
    const f = fields[c],
      v = cell(i, c),
      kind = inputKind(f.type)
    if (
      !dialog &&
      !f.ref &&
      !v?.deferred &&
      !(v instanceof Uint8Array) &&
      ['text', 'integer', 'decimal'].includes(kind) &&
      !/^enum/i.test(f.type) &&
      !(typeof v === 'string' && (v.length > 120 || v.includes('\n') || /^\s*[[{]/.test(v)))
    ) {
      sel.setEditing({ i, c, old: v })
      return
    }
    try {
      const answer = await ask({
        type: 'cell',
        title: targets.length > 1 ? '批量修改' : '编辑字段',
        field: f,
        batch: targets.length > 1,
        source: textSource(i, c),
        value: v?.deferred === 'text' ? v : await resolved(i, c),
        context: targets.length > 1 ? '将统一修改 ' + targets.length + ' 条记录' : f.hint,
        target: model.loadParams()
      })
      if (answer)
        applyCells(targets.map((k) => [k, c, answer.value?.useDefault && k < 0 ? undefined : answer.value]))
    } catch (e) {
      warn(e)
    }
  }
  function add(records = [{}]) {
    if (!canInsert || busy) return
    if (!model.isCurrent()) return warn('页面已变化，请重新添加记录')
    const next = new Map(drafts)
    let key = Array.from(next.keys()).reduce((m, v) => Math.min(m, v), 0)
    for (const changes of records) next.set(--key, { changes, add: true })
    stage(next)
    sel.focus(key, visible.find((c) => !fields[c].auto && !fields[c].generated) ?? visible[0])
    scroll.current?.scrollTo(0, 0)
  }
  async function duplicate(list) {
    try {
      const values = await model.materialize(
        list,
        names.map((_, c) => c)
      )
      add(
        values.map((r) =>
          Object.fromEntries(
            r.flatMap((v, c) => (fields[c].primary || fields[c].generated || v === undefined ? [] : [[c, v]]))
          )
        )
      )
    } catch (e) {
      warn(e)
    }
  }
  function remove(list) {
    const next = new Map(drafts)
    const restore = list.every((i) => drafts.get(i)?.deleted)
    for (const i of list) {
      if (i < 0) next.delete(i)
      else if (model.canChangeRow(i)) {
        const draft = next.get(i) || { changes: {} }
        if (restore && !Object.keys(draft.changes).length) next.delete(i)
        else next.set(i, { ...draft, deleted: !restore })
      }
    }
    stage(next)
    sel.clear()
  }
  function undoRows(list) {
    const next = new Map(drafts)
    list.forEach((i) => next.delete(i))
    stage(next)
    sel.clear()
  }
  async function manage() {
    const choice = await ask({ type: 'columns', title: '字段管理', names, visible })
    if (choice) {
      layout.columns(choice)
      sel.clear()
    }
  }
  const applySort = async (next) => {
    if (await navigate({ sort: next, offset: 0 })) setSortOpen(false)
  }
  function sortBy(c, multiple) {
    if (nativeCommand) return
    const old = sort.find((s) => s.name === names[c])
    const next = multiple ? [...sort] : []
    const position = multiple && old ? sort.indexOf(old) : next.length
    next.splice(position, 1, ...(old?.dir === -1 ? [] : [{ name: names[c], dir: old ? -1 : 1 }]))
    void applySort(next)
  }
  function presetFilter(c, operator, value) {
    setFilters({ ...emptyFilters, filters: [{ column: names[c], operator, value, group: 1 }] })
    setExpanded(true)
    setSortOpen(false)
  }
  async function searchAll(next = search, field = column) {
    const value = next.trim()
    return navigate({ offset: 0, search: value ? { value, column: field } : null })
  }
  async function changeScope(next) {
    if (next === 'page' && page.search && !(await searchAll(''))) return
    setScope(next)
    sel.clear()
  }
  function match(direction) {
    if (!indexes.length) return
    const index = indexes.indexOf(row)
    const i = indexes[index < 0 ? 0 : (index + direction + indexes.length) % indexes.length]
    const c = visible.find(
      (c) => (!column || names[c] === column) &&
        (matches.rows.get(i)?.includes(c) || textOf(cell(i, c)).toLowerCase().includes(term))
    )
    sel.focus(i, c, false, true)
  }
  async function relation(i, c) {
    const ref = fields[c].ref
    const source = connection.databases?.find((db) => db.name === database.name) || database
    const target =
      source.tables?.find((t) => t.name === ref.table) || database.tables?.find((t) => t.name === ref.table)
    if (!target) return warn('未找到关联表，请刷新连接')
    const value = await resolved(i, c)
    if (value == null || value?.useDefault) return warn('当前记录没有可定位的关联值')
    useTableDataTabsStore.getState().openTableData(connection, source, target, {
      initialFilter: {
        ...emptyFilters,
        filters: [{ column: ref.column, operator: 'equals', value: String(value) }]
      }
    })
  }
  async function exportRows(list, all = false) {
    try {
      const scopes = []
      if (list.length && list !== indexes)
        scopes.push({ label: '选中记录', count: list.length, getRows: () => model.materialize(list, visible) })
      if (indexes.length)
        scopes.push({
          label: '本页显示记录',
          count: indexes.length,
          getRows: () => model.materialize(indexes, visible)
        })
      scopes.push({ label: '全部匹配记录', stream })
      async function stream(consume, signal) {
        let offset = 0,
          after
        do {
          if (signal.aborted) throw Error('导出已取消')
          const data = await backend.tables.browse({ ...model.loadParams(), offset, limit: 500, after })
          if (!data.success) throw Error(data.message)
          try {
            const r = await backend.tables.readCells(
              data.token,
              data.rows.map((_, i) => i),
              visible
            )
            if (!r.success) throw Error(r.message)
            await consume(r.rows)
          } finally {
            void backend.tables.releasePage(data.token)
          }
          if (!data.hasNext) break
          after = data.nextKey
          offset += 500
        } while (true)
      }
      await ask({
        type: 'export',
        title: '导出表数据',
        rows: [],
        scopes,
        scope: all ? scopes.length - 1 : 0,
        initial: table.name + '_data',
        table: table.name,
        format: getPreference('exportFormat'),
        csv: {
          header: getPreference('csvHeader'),
          encoding: getPreference('csvEncoding'),
          delimiter: getPreference('delimiter')
        },
        columns: visible.map((c) => names[c]),
        context: '仅导出可见字段，按照当前排序输出。'
      })
    } catch (e) {
      warn(e)
    }
  }
  async function importFile(e) {
    const selected = e.target.files?.[0]
    e.target.value = ''
    if (!selected) return
    try {
      const records = JSON.parse(await selected.text(), (_, value) => {
        if (Number.isInteger(value) && !Number.isSafeInteger(value))
          throw Error('文件包含超出安全范围的整数，请用字符串保存大整数')
        return value
      })
      if (!Array.isArray(records) || !records.length || records.length > 500)
        throw Error('请选择包含 1 至 500 条记录的对象数组')
      const rows = records.map((record) => {
        if (!record || Array.isArray(record) || typeof record !== 'object') throw Error('每条记录必须是对象')
        return Object.fromEntries(
          Object.entries(record).map(([name, value]) => {
            const c = names.indexOf(name)
            if (c < 0 || fields[c].generated) throw Error('无法写入字段 ' + name)
            return [c, value != null && typeof value === 'object' ? JSON.stringify(value) : value]
          })
        )
      })
      add(rows)
    } catch (e) {
      warn(e)
    }
  }
  function more(e) {
    options(e, [
      ['查看查询语句', showSql, !page.sql],
      [
        '在查询编辑器中打开',
        () => useQueryTabsStore.getState().openQueryWithSql(connection.id, database.name, page.sql, [connection]),
        !page.sql
      ],
      [
        '查看表信息',
        () => useDialogStore.getState().actions.openTableInfoDialog(connection, database, table),
        readOnlyGrid
      ],
      ['导入数据（JSON）', () => file.current.click(), !canInsert || busy],
      ['分批导出全部匹配记录', () => exportRows([], true), disabled || dirty],
      ['自动调整所有列宽', () => layout.fit()],
      [layout.fill ? '按内容显示' : '铺满窗口', () => layout.setFill(!layout.fill)],
      [
        '恢复默认布局',
        () => {
          layout.columns(null)
          layout.fit()
          setDetails('off')
          sel.clear()
        }
      ],
      [details === 'full' ? '返回表格' : '单条记录视图', () => toggleDetails('full')],
      [
        '清空排序与筛选',
        async () => {
          if (await navigate({ sort: [], filter: null, search: null, offset: 0 })) {
            setSearch('')
            setColumn('')
            setExpanded(false)
            setSortOpen(false)
          }
        }
      ]
    ])
  }
  function headerMenu(e, c) {
    const order = (dir) => ({ dir, name: names[c] })
    options(e, [
      ...(nativeCommand ? [] : [
        ['升序排列', () => applySort([order(1)])],
        ['降序排列', () => applySort([order(-1)])],
        ['添加到多列排序', () => applySort([...sort.filter((s) => s.name !== names[c]), order(1)])],
        [
          '取消该字段排序',
          () => applySort(sort.filter((s) => s.name !== names[c])),
          !sort.some((s) => s.name === names[c])
        ],
        ['按此字段筛选', () => presetFilter(c, 'contains', '')]
      ]),
      ['复制字段名称', () => copy(names[c])],
      ['复制当前页整列', () => sel.copyRows(indexes, [c])],
      [layout.pin === names[c] ? '取消固定' : '固定到最左侧', () => layout.freeze(c)],
      [
        '隐藏当前字段',
        () => {
          layout.columns(visible.filter((j) => j !== c))
          sel.clear()
        },
        visible.length === 1
      ],
      ['显示所有字段', () => layout.columns(null)],
      ['自动调整列宽', () => layout.fit(c)],
      ['查看字段信息', () => view('字段信息', fields[c].hint)],
      !readOnlyGrid && ['设计表', () => onDesignTable(connection, database, table), dirty]
    ])
  }
  async function copyStatements(list, kind) {
    const data = await model.materialize(
      list,
      names.map((_, i) => i)
    )
    const sql = data.map((values) => {
      if (kind === 'insert') {
        const columns = fields.flatMap((f, i) =>
          !f.generated && values[i] !== undefined && !values[i]?.useDefault ? [i] : []
        )
        if (!columns.length) return 'INSERT INTO ' + identifier(table.name) + ' DEFAULT VALUES;'
        return insertSql(
          table.name,
          columns.map((c) => names[c]),
          columns.map((c) => values[c])
        )
      }
      const where = fields
        .flatMap((f, i) => {
          if (!f.primary) return []
          if (values[i] == null) throw Error('缺少主键值')
          return [identifier(f.name) + ' IS ' + literal(values[i])]
        })
        .join(' AND ')
      if (!where) throw Error('缺少主键')
      if (kind === 'delete') return 'DELETE FROM ' + identifier(table.name) + ' WHERE ' + where + ';'
      const assignments = fields.flatMap((f, i) =>
        f.primary || f.generated
          ? []
          : [identifier(f.name) + ' = ' + (values[i]?.useDefault ? (f.defaultSql ?? 'NULL') : literal(values[i]))]
      )
      if (!assignments.length) throw Error('没有可修改字段')
      return 'UPDATE ' + identifier(table.name) + ' SET ' + assignments.join(', ') + ' WHERE ' + where + ';'
    })
    await copy(sql.join('\n'))
  }
  function recordItems(list) {
    const single = list.length === 1
    const i = list[0]
    return [
      single && [
        '查看记录详情',
        () => {
          sel.focus(i)
          setDetails('side')
        }
      ],
      canInsert && ['新增记录', () => add()],
      canInsert && ['复制为新记录', () => duplicate(list)],
      ['复制' + (single ? '整行' : '选中记录'), () => sel.copyRows(list)],
      [
        '复制为',
        [
          ['复制为新增语句', () => copyStatements(list, 'insert')],
          editable && ['复制为修改语句', () => copyStatements(list, 'update'), list.some((k) => k < 0)],
          editable && ['复制为删除语句', () => copyStatements(list, 'delete'), list.some((k) => k < 0)],
          [
            '复制为 JSON',
            async () =>
              copy(
                serialize(
                  visible.map((c) => names[c]),
                  await model.materialize(list, visible),
                  'json'
                )
              )
          ],
          [
            '复制为 CSV',
            async () =>
              copy(
                serialize(
                  visible.map((c) => names[c]),
                  await model.materialize(list, visible),
                  'csv'
                )
              )
          ]
        ]
      ],
      ['导出选中记录', () => exportRows(list), dirty],
      list.every(model.canChangeRow) && [
        list.every((k) => drafts.get(k)?.deleted) ? '恢复记录' : '标记删除',
        () => remove(list)
      ],
      ['撤销选中记录修改', () => undoRows(list), !list.some((k) => drafts.has(k))],
      checked.size > 0 && ['取消选择', sel.clear]
    ]
  }
  function indexMenu(e, i) {
    const list = checked.has(i) ? ids : [i]
    if (!checked.has(i)) sel.focus(i)
    options(e, recordItems(list))
  }
  async function rowMenu(e, i, c) {
    e.preventDefault()
    const inRange = sel.inside(i, c)
    const batch = checked.has(i) ? ids : inRange ? sel.rows : [i]
    const targetCols = inRange && !checked.size ? sel.cols : [c]
    if (!inRange && !checked.has(i)) sel.focus(i, c)
    const change = (value) =>
      applyCells(
        batch.flatMap((k) => targetCols.map((j) => [k, j, value?.useDefault && k < 0 ? undefined : value]))
      )
    const v = cell(i, c)
    async function filterByValue(operator) {
      try {
        const full = await resolved(i, c)
        if (model.isCurrent()) presetFilter(c, operator, full == null ? '' : textOf(full))
      } catch (err) {
        warn(err)
      }
    }
    options(e, [
      canEdit(i, c) && [
        batch.length > 1 ? '批量修改此字段' : '编辑单元格',
        () => edit(i, c, batch.length > 1, batch)
      ],
      ['查看完整内容', () => inspect(i, c)],
      ['复制值', async () => copy(textOf(await resolved(i, c)))],
      inRange &&
        sel.rows.length * sel.cols.length > 1 && ['复制选区', () => sel.copyRows(sel.rows, sel.cols, false)],
      canEdit(i, c) && ['粘贴', async () => sel.paste(await navigator.clipboard.readText(), i, c)],
      ['复制字段名称', () => copy(names[c])],
      canEdit(i, c) && [
        '设置选区值',
        [
          ['设为空值（NULL）', () => change(null), targetCols.some((j) => !fields[j].nullable)],
          canEdit(i, c) && ['设为空字符串', () => change('')],
          canEdit(i, c) && ['使用数据库默认值', () => change(defaultValue)]
        ]
      ],
      canEdit(i, c) &&
        Object.hasOwn(drafts.get(i)?.changes || {}, c) && [
          '撤销当前单元格',
          () => applyCells([[i, c, undefined]])
        ],
      !nativeCommand && [
        '按当前值筛选',
        [
          ['筛选等于当前值', () => filterByValue(v == null ? 'isNull' : v === '' ? 'isEmpty' : 'equals')],
          ['筛选不等于当前值', () => filterByValue(v == null ? 'isNotNull' : v === '' ? 'isNotEmpty' : 'notEquals')],
          ['筛选包含当前值', () => filterByValue('contains')]
        ],
        v?.deferred === 'binary' || v?.useDefault || v === undefined
      ],
      fields[c].ref && ['查看关联记录', () => relation(i, c)],
      batch.length === 1 && [
        '查看记录详情',
        () => {
          sel.focus(i, c)
          setDetails('side')
        }
      ],
      [batch.length > 1 ? '选中记录操作' : '整行操作', recordItems(batch)]
    ])
  }
  function display(i, c, v) {
    if (v === undefined && fields[c].auto) return <small>自动生成</small>
    if (v === undefined && fields[c].generated) return <small>自动计算</small>
    if (v === undefined && !fields[c].nullable && fields[c].defaultSql == null)
      return <small className="nt-required">必填</small>
    if (v === undefined || v?.useDefault) return <small>默认值</small>
    if (v === null) return <small className="cell-null">{nullDisplay}</small>
    if (v === '') return <small>空字符串</small>
    if (v?.deferred === 'text') return <span>{textOf(v)}</span>
    if (typeof v === 'string' && v.length > 4096) return <span>{v.slice(0, 120)}…</span>
    if (v?.deferred)
      return (
        <button className="nt-large" title="查看完整内容" onClick={() => inspect(i, c)}>
          {textOf(v)}
        </button>
      )
    if (preview && names[c] === 'status' && states.has(v))
      return <span className={'nx-order-state ' + states.get(v)}>{v}</span>
    if (preview && names[c] === 'amount' && typeof v === 'number') return orderAmounts.format(v)
    if (typeof v === 'string' && /^date|^timestamp/i.test(fields[c].type)) {
      return dateFormat === 'slash'
        ? v.replace(/^(\d{4})-(\d\d)-(\d\d)/, '$1/$2/$3')
        : dateFormat === 'iso'
          ? v.replace(/^(\d{4}-\d\d-\d\d) /, '$1T')
          : v
    }
    if (term && (!matchColumn || matchColumn === names[c])) {
      const s = textOf(v),
        pos = s.toLowerCase().indexOf(term)
      if (pos >= 0)
        return (
          <>
            {s.slice(0, pos)}
            <mark>{s.slice(pos, pos + term.length)}</mark>
            {s.slice(pos + term.length)}
          </>
        )
    }
    return <CellRenderer value={v} />
  }
  function renderCell(i, c, v) {
    if (editing?.i === i && editing.c === c)
      return (
        <input
          className="nt-edit"
          autoFocus
          onFocus={(e) => e.target.select()}
          value={v == null || v?.useDefault ? '' : String(v)}
          onChange={(e) => applyCells([[i, c, e.target.value]])}
          onBlur={() => sel.setEditing(null)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (['Escape', 'Enter', 'Tab'].includes(e.key)) {
              e.stopPropagation()
              e.preventDefault()
              if (e.key === 'Escape') applyCells([[i, c, editing.old]])
              sel.focus(
                i,
                e.key === 'Tab' ? (visible[visible.indexOf(c) + (e.shiftKey ? -1 : 1)] ?? c) : c,
                false,
                true
              )
            }
          }}
        />
      )
    return (
      <>
        {display(i, c, v)}
        {fields[c].ref && v != null && !v?.useDefault && (
          <button className="nt-ref" title="查看关联记录" onClick={() => relation(i, c).catch(warn)}>
            <ArrowSquareOut />
          </button>
        )}
      </>
    )
  }
  function cellProps(i, c) {
    const changed = Object.hasOwn(drafts.get(i)?.changes || {}, c)
    return {
      className: [
        sel.inside(i, c) ? 'nt-selected' : '',
        i === row && col === c ? 'nt-current' : '',
        changed ? 'nt-dirty' : '',
        editing?.i === i && editing.c === c ? 'nt-editing' : '',
        /bool/i.test(fields[c].type) || names[c] === 'status' ? 'nt-center' : ''
      ].join(' '),
      title:
        changed && i >= 0
          ? '原始值 · ' + textOf(page.rows[i][c])
          : canEdit(i, c)
            ? '双击或按 F2 编辑，右键查看更多操作'
            : '只读 · 双击查看内容',
      onMouseDown: (e) => sel.pointer(e, i, c),
      onMouseEnter: (e) => sel.enter(e, i, c)
    }
  }
  const toggleLock = async () => {
    if (
      model.locked &&
      !(await confirm({
        title: '允许生产环境写入？',
        message: context,
        detail: '修改将先暂存，提交时需要再次确认。',
        confirmLabel: '允许写入'
      }))
    )
      return
    model.setUnlocked(!model.unlocked)
  }
  function toggleDetails(mode) {
    if (details === mode) return setDetails('off')
    if (!ids.length && indexes.length) sel.focus(indexes[0])
    setDetails(mode)
  }
  const selected = ids.length
  const removeDisabled = disabled || !selected || !ids.every(model.canChangeRow)
  const indexWidth = showNumbers ? Math.max(48, 34 + String(page.offset + page.rows.length).length * 8) : 34
  return (
    <section
      className={'table-data-workspace nt-workspace' + (active ? ' active' : '')}
      onFocusCapture={(e) => setInteracting(e.target.matches('input,textarea,select,.ng-grid'))}
      onBlurCapture={() => setInteracting(false)}
    >
      <header className="nx-q nt-top">
        <div className="nx-location" title={context}>
          <Database />
          <span translate="no">{connection.name}</span>
          <i>/</i>
          <span translate="no">{database.name}</span>
          {table.schemaName && (
            <>
              <i>/</i>
              <span translate="no">{table.schemaName}</span>
            </>
          )}
          <i>/</i>
          <strong translate="no">{table.name}</strong>
        </div>
        {model.production && (
          <button
            className="nt-production"
            onClick={toggleLock}
            disabled={(dirty && !model.locked) || busy || readOnlyGrid}
          >
            生产环境 · {model.locked ? '只读，点击解锁' : '点击锁定'}
          </button>
        )}
        <span className="nt-access" title={reason}>
          {reason || (page.token ? '可编辑' : '')}
        </span>
        <span className="nq-spacer" />
        <button aria-pressed={details === 'side'} onClick={() => toggleDetails('side')} title="记录详情">
          <SidebarSimple />
          详情
        </button>
        <button aria-pressed={details === 'full'} onClick={() => toggleDetails('full')} title="切换表格和记录视图">
          <Table />
          {details === 'full' ? '表格视图' : '记录视图'}
        </button>
        {!readOnlyGrid && (
          <button onClick={() => onDesignTable(connection, database, table)} disabled={dirty || busy}>
            <PencilSimple />
            设计表
          </button>
        )}
        <input hidden ref={file} type="file" accept=".json" onChange={importFile} />
        <button onClick={more} title="更多操作">
          <DotsThree weight="bold" />
        </button>
      </header>
      <div className="nx-q nt-actions">
        {!readOnlyGrid && (
          <>
            <button
              className="nq-primary"
              disabled={disabled || !canInsert}
              onClick={() => add()}
              title="新增记录"
            >
              <Plus />
              新增记录
            </button>
            <button
              disabled={disabled || !selected || !canInsert}
              title="复制为新记录"
              onClick={() => duplicate(ids)}
            >
              <Copy />
              <span>复制</span>
            </button>
            <button disabled={removeDisabled} title="删除或恢复选中记录" onClick={() => remove(ids)}>
              <Trash />
              <span>{selected && ids.every((i) => drafts.get(i)?.deleted) ? '恢复' : '删除'}</span>
            </button>
            <i />
            <button
              disabled={!dirty || busy || !canInsert}
              className={dirty ? 'nq-primary' : ''}
              title="保存全部修改"
              onClick={() => model.save()}
            >
              <Check />
              <span>保存</span>
            </button>
            <button
              disabled={!dirty || busy}
              title="撤销全部修改"
              onClick={async () => {
                if (await confirm({ title: '撤销全部修改？', message: model.summary, confirmLabel: '撤销全部' })) {
                  model.reset()
                  sel.clear()
                }
              }}
            >
              <ArrowCounterClockwise />
              <span>撤销</span>
            </button>
            <i />
          </>
        )}
        <button onClick={() => navigate({})} disabled={busy || !connection.open} title="刷新数据">
          <ArrowsClockwise />
          <span>刷新</span>
        </button>
        {!nativeCommand && (
          <>
            <button
              aria-pressed={expanded || !!filter}
              title="筛选"
              disabled={disabled}
              onClick={() => {
                setExpanded(!expanded)
                setSortOpen(false)
                if (!expanded) setFilters(filter || emptyFilters)
              }}
            >
              <Funnel />
              <span>筛选</span>
              {filter?.filters.length}
            </button>
            <button
              aria-pressed={sortOpen || !!sort.length}
              title="多字段排序"
              disabled={disabled}
              onClick={() => {
                setSortOpen(!sortOpen)
                setExpanded(false)
                setSortDraft(sort.length ? sort : [{ name: names[0], dir: 1 }])
              }}
            >
              <SortAscending />
              <span>排序</span>
              {sort.length || ''}
            </button>
          </>
        )}
        <button title="管理字段" disabled={disabled} onClick={manage}>
          <Columns />
          <span>字段</span>
        </button>
        <button
          title="导出选中、本页或全部匹配记录"
          disabled={disabled || dirty || !page.rows.length}
          onClick={() => exportRows(checked.size ? ids : indexes)}
        >
          <DownloadSimple />
          <span>导出</span>
        </button>
        <div className="nt-search">
          <select
            value={scope}
            aria-label="搜索范围"
            disabled={busy}
            onChange={(e) => changeScope(e.target.value)}
          >
            <option value="page">本页</option>
            {!nativeCommand && <option value="all">全表</option>}
          </select>
          <select value={column} title="搜索字段" onChange={(e) => setColumn(e.target.value)}>
            <option value="">全部字段</option>
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <input
            ref={searchBox}
            type="search"
            value={search}
            placeholder={scope === 'all' ? '回车搜索全表' : '搜索本页数据'}
            onChange={(e) => {
              const next = e.target.value
              setSearch(next)
              if (!next && page.search)
                void searchAll('').then((ok) => {
                  if (!ok) setSearch(page.search.value)
                })
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                if (scope === 'all') void searchAll()
                else match(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <button
            title={scope === 'all' ? '搜索全表' : '下一处，按住 Shift 查找上一处'}
            disabled={busy}
            onClick={(e) => (scope === 'all' ? searchAll() : match(e.shiftKey ? -1 : 1))}
          >
            <MagnifyingGlass />
          </button>
        </div>
      </div>
      {page.search && (
        <div className="nx-q nt-notice">
          全表搜索 · {page.search.column || '全部字段'} · {page.search.value}
          <button
            onClick={async () => {
              if (await searchAll('')) setSearch('')
            }}
          >
            <X />
            清除
          </button>
        </div>
      )}
      <Filters
        filter={filter}
        model={model}
        layout={layout}
        expanded={expanded}
        setExpanded={setExpanded}
        draft={filters}
        setDraft={setFilters}
      />
      {sortOpen && (
        <div className="nx-q nt-sort">
          {sortDraft.map((s, j) => (
            <div key={j}>
              <span>{j + 1}</span>
              <select
                value={s.name}
                onChange={(e) =>
                  setSortDraft(sortDraft.map((a, k) => (k === j ? { ...s, name: e.target.value } : a)))
                }
              >
                {names.map((n) => (
                  <option key={n} disabled={s.name !== n && sortDraft.some((a) => a.name === n)}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                value={s.dir}
                onChange={(e) =>
                  setSortDraft(sortDraft.map((a, k) => (k === j ? { ...s, dir: +e.target.value } : a)))
                }
              >
                <option value={1}>升序</option>
                <option value={-1}>降序</option>
              </select>
              <button title="移除排序" onClick={() => setSortDraft(sortDraft.filter((_, k) => k !== j))}>
                <X />
              </button>
            </div>
          ))}
          <button
            disabled={sortDraft.length >= names.length}
            onClick={() =>
              setSortDraft([
                ...sortDraft,
                { name: names.find((n) => !sortDraft.some((s) => s.name === n)), dir: 1 }
              ])
            }
          >
            <Plus />
            添加排序
          </button>
          <button className="nq-primary" disabled={busy} onClick={() => applySort(sortDraft)}>
            应用排序
          </button>
          <button onClick={() => applySort([])}>清空排序</button>
        </div>
      )}
      {dirty && (
        <div className="nx-q nt-notice">
          <strong>待保存 {drafts.size} 条</strong>
          {model.summary}
          <button disabled={busy} onClick={() => model.save(true)}>
            查看变更和语句
          </button>
          {checked.size > 1 && (
            <button disabled={busy} onClick={() => undoRows(ids)}>
              撤销选中记录
            </button>
          )}
        </div>
      )}
      {model.error && (
        <div className="nx-q nt-notice nt-error" role="alert">
          <span>{model.error}</span>
          <button onClick={() => model.setError('')} title="关闭提示">
            <X />
          </button>
        </div>
      )}
      {model.loading ? (
        <TableProgress stop={model.stop} />
      ) : model.saveProgress && !request ? (
        <TableProgress saving={model.saveProgress} />
      ) : matches.busy && <TableProgress />}
      <div className="nt-body" aria-busy={busy}>
        {details !== 'full' && (
          <div
            className={'nx-q nt-data' + (striped ? ' striped' : '')}
            style={{ '--nt-font': layout.size + 'px' }}
          >
            <DataGrid
              scroll={scroll}
              names={names}
              visible={visible}
              indexes={indexes}
              rowAt={rowAt}
              fields={fields}
              width={layout.width}
              resize={layout.resize}
              fit={layout.fit}
              fill={layout.fill}
              frozen={layout.frozen}
              metadata={layout.metadata}
              rowHeight={sel.rowHeight}
              indexWidth={indexWidth}
              numberAt={showNumbers ? (i) => page.offset + i + 1 : false}
              selected={checked}
              onSelect={sel.select}
              onSelectAll={sel.selectAll}
              sort={sort.map((s) => ({ ...s, col: names.indexOf(s.name) }))}
              sortBy={sortBy}
              drafts={drafts}
              edit={(i, c) => (doubleClick ? edit(i, c) : inspect(i, c))}
              cellProps={cellProps}
              renderCell={renderCell}
              rowMenu={rowMenu}
              headerMenu={headerMenu}
              indexMenu={indexMenu}
              onKeyDown={sel.keydown}
              onPaste={sel.onPaste}
              empty={
                busy || matches.busy ? '' : model.error ? '未能加载数据' : term || filter ? '没有符合条件的记录' : '表中暂无记录'
              }
            />
          </div>
        )}
        {details !== 'off' && (
          <RecordDetails
            model={model}
            selection={sel}
            indexes={indexes}
            close={() => setDetails('off')}
            edit={edit}
            view={inspect}
            copy={copy}
            render={display}
            relation={(i, c) => relation(i, c).catch(warn)}
            full={details === 'full'}
          />
        )}
      </div>
      <TablePager
        model={model}
        stats={sel.stats}
        visible={visible.length}
        matched={term ? indexes.length : null}
        selected={checked.size}
        viewSql={showSql}
      />
      {menu && <QueryMenu menu={menu} close={() => setMenu(null)} />}
      {request && <TableDialogs key={request.type} request={request} finish={finish} />}
      {confirmDialog}
    </section>
  )
}
