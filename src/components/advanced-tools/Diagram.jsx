import { useExportDialog } from '../ExportFileResult'
import ToolProgress from './ToolProgress'
import { useMemo, useState, useRef } from 'react'
import {
  ReactFlow,
  Handle,
  Position,
  Controls,
  Background,
  MiniMap,
  MarkerType,
  useNodesState,
  getNodesBounds
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { FloppyDisk, ArrowsOut, FlowArrow, Table, SidebarSimple } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useTabStore, useTableDataTabsStore, useTableDesignerTabsStore, useConnectionStore } from '../../stores'
import { useSaveShortcut } from '../../hooks/useSaveShortcut'
import { useCommands } from '../layout/commands'
import { useConfirmDialog } from '../ConfirmDialog'
import { useJob, useList, locationOf } from './jobs'

import { DatabaseFields, ToolSearch, useToolDatabase, ToolEmpty, ToolError } from './ToolControls'
import { Check } from './fields'

const width = 292
const heightOf = (node) => 44 + 30 * node.data.fields.length + (node.data.omitted ? 26 : 0)
function Entity({ data, selected }) {
  return (
    <div className={'wb-entity' + (selected ? ' selected' : '')}>
      <header title={data.tableName}>
        <Table weight="duotone" />
        <span>{data.tableName}</span>
        <small>{data.columns.length} 列</small>
      </header>
      {data.fields.map((c) => (
        <div key={c._id} title={c.name + ' · ' + c.typeDefinition}>
          <Handle type="target" position={Position.Left} id={'in' + c._id} />
          <b className={c.primaryKey ? 'pk' : 'fk'}>{c.primaryKey ? 'PK' : c.foreign ? 'FK' : ''}</b>
          <span>{c.name}</span>
          <small>{c.typeDefinition || c.type}</small>
          <Handle type="source" position={Position.Right} id={'out' + c._id} />
        </div>
      ))}
      {data.omitted > 0 && <footer>另有 {data.omitted} 个字段</footer>}
    </div>
  )
}
const nodeTypes = { entity: Entity }
function graph(tables, compact, manual) {
  const edges = []
  const byName = new Map(tables.map((t) => [t.tableName, t]))
  const referenced = new Map(tables.map((t) => [t.tableName, new Set()]))
  for (const t of tables)
    for (const fk of t.foreignKeys) {
      for (const column of fk.referencedColumns) referenced.get(fk.referencedTable)?.add(column)
    }
  const nodes = tables.map((t, n) => {
    const fields = t.columns.map((c) => ({
      ...c,
      foreign: t.foreignKeys.some((f) => f.columns.includes(c._id))
    }))
    for (const fk of t.foreignKeys) {
      const parent = byName.get(fk.referencedTable)
      if (!parent) continue
      const unique = [
        t.columns.filter((c) => c.primaryKey).map((c) => c._id),
        ...t.indexes.filter((k) => k.type === 'UNIQUE').map((k) => k.columns)
      ].some((cols) => cols.length && cols.every((c) => fk.columns.includes(c)))
      fk.columns.forEach((col, k) => {
        const ref =
          parent.columns.find((c) => c.name === fk.referencedColumns[k]) ||
          parent.columns.filter((c) => c.primaryKey)[k]
        if (!ref) return
        edges.push({
          id: JSON.stringify([n, fk._id, k]),
          source: t.tableName,
          target: parent.tableName,
          sourceHandle: 'out' + col,
          targetHandle: 'in' + ref._id,
          label: unique ? '1 : 1' : 'N : 1',
          data: { title: fk.name }
        })
      })
    }
    const visible = compact
      ? fields.filter(
          (c) =>
            c.primaryKey ||
            c.foreign ||
            manual.some(
              (e) =>
                (e.source === t.tableName && e.sourceHandle === 'out' + c._id) ||
                (e.target === t.tableName && e.targetHandle === 'in' + c._id)
            ) ||
            referenced.get(t.tableName).has(c.name)
        )
      : fields
    if (!visible.length && compact) visible.push(...fields.slice(0, 3))
    return {
      id: t.tableName,
      type: 'entity',
      data: { ...t, fields: visible, omitted: fields.length - visible.length },
      position: { x: (n % 3) * 350, y: Math.floor(n / 3) * 300 }
    }
  })
  return { nodes, edges: [...edges, ...manual] }
}
async function layout(nodes, edges) {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js')
  const res = await new ELK().layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.layered.spacing.nodeNodeBetweenLayers': '148',
      'elk.spacing.nodeNode': '52'
    },
    children: nodes.map((n) => ({ id: n.id, width, height: heightOf(n) })),
    edges: edges.map((e, i) => ({ id: 'link' + i, sources: [e.source], targets: [e.target] }))
  })
  const positions = new Map(res.children.map((n) => [n.id, { x: n.x, y: n.y }]))
  return nodes.map((n) => ({ ...n, position: positions.get(n.id) || n.position }))
}
export default function Diagram(tools) {
  const [sidebar, toggleSidebar] = useState(true)
  const [zoom, setZoom] = useState(100)
  const [tables, setTables] = useState([])
  const [nodes, setNodes, onNodesChange] = useNodesState([])
  const [manual, link] = useState([])
  const [hidden, hide] = useState([])
  const [compact, reduce] = useState(false)
  const [search, setSearch] = useState('')
  const [focus, select] = useState('')
  const [name, rename] = useState('默认布局')
  const [activity, pending] = useState('')
  const busy = !!activity || !!tools.busy
  const canvas = useRef(null)
  const flow = useRef(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const db = useToolDatabase(tools, { initial: tools.initialSource, withTables: true, onChange: reset })
  const source = locationOf(db)
  const scope = JSON.stringify([source.connectionId, source.databaseName, source.schemaName])
  const layouts = useList('layout', scope)
  const { showExportResult, exportDialog } = useExportDialog(tools.active)
  const job = useJob(tools, { source })
  const update = (dirty) => useTabStore.getState().updateTool(tools.id, { dirty })
  function reset() {
    setSearch('')
    setTables([])
    setNodes([])
    link([])
    hide([])
    select('')
    update(false)
    job.reset()
  }
  const all = useMemo(() => graph(tables, compact, manual), [tables, compact, manual])
  const current = tables.find((t) => t.tableName === focus)
  const selectedEdges = all.edges.filter((e) => e.source === focus || e.target === focus)
  const excluded = new Set(hidden)
  const related = new Set(selectedEdges.flatMap((e) => [e.source, e.target]))
  const query = search.trim().toLowerCase()
  const matches = tables.filter((t) =>
    [t.tableName, ...t.columns.map((c) => c.name)].some((n) => n.toLowerCase().includes(query))
  )
  const matchingFields = current?.columns.filter((c) => !query || c.name.toLowerCase().includes(query)) || []
  const visibleEdges = all.edges.filter((e) => !excluded.has(e.source) && !excluded.has(e.target))
  const edges = visibleEdges.map((e) => {
    const active = e.source === focus || e.target === focus
    const stroke = e.data?.logical ? '#d98c30' : '#5888e8'
    return {
      ...e,
      type: 'smoothstep',
      className: focus && !active ? 'er-dim' : '',
      label: active || (!focus && visibleEdges.length <= 16) ? e.label : undefined,
      labelStyle: { fill: 'var(--text)', fontSize: 12, fontWeight: 600 },
      labelBgStyle: { fill: 'var(--bg-elevated)', stroke: 'var(--nx-line)' },
      style: { stroke, strokeDasharray: e.data?.logical ? '6,4' : '', strokeWidth: active ? 2.6 : 1.7 },
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke }
    }
  })
  const positions = new Map(nodes.map((n) => [n.id, n]))
  const shown = all.nodes
    .filter((n) => !excluded.has(n.id))
    .map((n) => ({ ...(positions.get(n.id) || n), data: n.data, selected: n.id === focus }))
  function view(list, anchor, overview = false) {
    if (!list.length) return
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const api = flow.current
        if (!api || !canvas.current) return
        const bounds = getNodesBounds(list.map((n) => ({ ...n, measured: { width, height: heightOf(n) } })))
        const { clientWidth: w, clientHeight: h } = canvas.current
        if (overview || (!anchor && bounds.width <= w * 1.06 && bounds.height <= h * 1.06)) {
          void api.fitView({ padding: 0.09, maxZoom: 1.05 })
          return
        }
        const node = list.find((n) => n.id === anchor) || list[0]
        void api.setViewport({
          x: Math.max(24, (w - width) / 2) - node.position.x,
          y: Math.max(24, (h - heightOf(node)) / 2) - node.position.y,
          zoom: 1
        })
      })
    )
  }
  async function arrange(list = shown, lines = edges, anchor = focus) {
    if (!list.length) return
    pending('正在计算关系图布局 · ' + list.length + ' 张表')
    try {
      const moved = await layout(list, lines)
      const ids = new Set(moved.map((n) => n.id))
      setNodes((prev) => [...moved, ...prev.filter((n) => !ids.has(n.id))])
      view(moved, anchor)
    } catch (e) {
      job.setError(e.message)
    } finally {
      pending('')
    }
  }
  async function load() {
    if (tools.dirty && !(await confirm({ title: '重新读取', message: '重新读取会放弃未保存布局，是否继续？' })))
      return
    await job.submit('er', { source }, async (res) => {
      if (!res.success) return
      reset()
      const selected = tools.config?.selected
      const items = selected?.length && Number(tools.initialSource?.connectionId) === source.connectionId &&
        tools.initialSource.databaseName === source.databaseName && tools.initialSource.schemaName === source.schemaName
        ? res.source.tables.filter(t => selected.includes(t.tableName)) : res.source.tables
      setTables(items)
      if (!items.length) {
        job.setError('所选数据库没有可绘制的数据表')
        return
      }
      const simple = items.length > 8 || items.some((t) => t.columns.length > 16)
      reduce(simple)
      const g = graph(items, simple, [])
      const connected = new Set(g.edges.flatMap((e) => [e.source, e.target]))
      const neighbors = new Set(
        g.edges
          .filter((e) => e.source === source.tableName || e.target === source.tableName)
          .flatMap((e) => [e.source, e.target])
      )
      const rank = (id) => (id === source.tableName ? 3 : neighbors.has(id) ? 2 : connected.has(id) ? 1 : 0)
      const count = Math.min(80, items.length)
      const ordered = g.nodes.slice().sort((a, b) => rank(b.id) - rank(a.id))
      const subset = ordered.slice(0, count)
      hide(ordered.slice(count).map((n) => n.id))
      select(source.tableName || '')
      setNodes(g.nodes)
      await arrange(
        subset,
        g.edges.filter((e) => subset.some((n) => n.id === e.source) && subset.some((n) => n.id === e.target)),
        source.tableName || ''
      )
    })
  }
  async function hydrateTables(visible) {
    const requested = tables.filter((t) => t.lazy && visible.has(t.tableName)).map((t) => t.tableName)
    if (!requested.length) return tables
    const response = await job.submit('er', { source, requested })
    if (!response?.success) return null
    const details = new Map(response.source.tables.map((t) => [t.tableName, t]))
    const next = tables.map((t) => details.get(t.tableName) || t)
    setTables(next)
    return next
  }
  // 浏览、展开和收起不重排手动布局，只给首次显示的数据表分配空位。
  function keepLayout(items, simple, skip, anchor) {
    const latest = graph(items, simple, manual).nodes
    const visible = latest.filter((n) => !skip.has(n.id))
    const taken = []
    function place(n) {
      const old = positions.get(n.id)
      const position = { ...(old?.position || n.position) }
      for (const other of taken) {
        if (
          Math.abs(other.position.x - position.x) < width + 24 &&
          position.y + heightOf(n) + 24 > other.position.y &&
          position.y < other.position.y + heightOf(other) + 24
        ) {
          position.y = other.position.y + heightOf(other) + 24
        }
      }
      taken.push({ ...n, position })
    }
    const sorted = visible.sort(
      (a, b) => (positions.get(a.id)?.position.y || 0) - (positions.get(b.id)?.position.y || 0)
    )
    for (const n of sorted.filter((n) => !excluded.has(n.id))) place(n)
    taken.sort((a, b) => a.position.y - b.position.y)
    for (const n of sorted.filter((n) => excluded.has(n.id))) {
      place(n)
      taken.sort((a, b) => a.position.y - b.position.y)
    }
    setNodes([...taken, ...nodes.filter((n) => skip.has(n.id))])
    if (anchor || !shown.length) view(taken, anchor)
  }
  async function changeVisible(next, anchor = focus) {
    const skip = new Set(next)
    const items = await hydrateTables(new Set(tables.map((t) => t.tableName).filter((id) => !skip.has(id))))
    if (!items) return
    hide(next)
    select(skip.has(anchor) ? '' : anchor)
    update(true)
    keepLayout(items, compact, skip, anchor)
  }
  function locate(id) {
    if (excluded.has(id)) {
      changeVisible(
        hidden.filter((k) => k !== id),
        id
      )
      return
    }
    select(id)
    view(shown, id)
  }
  function changeFields(value) {
    reduce(value)
    update(true)
    keepLayout(tables, value, excluded, focus)
  }
  async function save() {
    if (busy || job.busy) return
    if (!tables.length || !name.trim()) return job.setError('请先生成关系图并填写布局名称')
    pending('保存布局 · ' + name.trim())
    try {
      await backend.tools.store('layout', {
        scope,
        id: JSON.stringify([scope, name.trim()]),
        title: name.trim(),
        positions: nodes.map((n) => [n.id, n.position]),
        hidden,
        compact,
        manual,
        started: Date.now()
      })
      layouts.refresh()
      update(false)
      job.setError('')
    } catch (e) {
      job.setError(e.message)
    } finally {
      pending('')
    }
  }
  async function restore(entry) {
    if (!entry) return
    const items = await hydrateTables(
      new Set(tables.map((t) => t.tableName).filter((id) => !entry.hidden.includes(id)))
    )
    if (!items) return
    const pos = new Map(entry.positions)
    const restored = graph(items, entry.compact, []).nodes.map((n) => ({
      ...n,
      position: pos.get(n.id) || n.position
    }))
    setNodes(restored)
    select('')
    reduce(entry.compact)
    hide(entry.hidden)
    rename(entry.title)
    const valid = entry.manual.filter((edge) =>
      [edge.source, edge.target].every((key, i) =>
        tables.find((t) => t.tableName === key)?.columns.some((c) => c.name === edge.data.fields[i])
      )
    )
    link(
      valid.map((e) => ({
        ...e,
        sourceHandle:
          'out' +
          tables.find((t) => t.tableName === e.source).columns.find((c) => c.name === e.data.fields[0])._id,
        targetHandle:
          'in' +
          tables.find((t) => t.tableName === e.target).columns.find((c) => c.name === e.data.fields[1])._id
      }))
    )
    update(false)
    view(restored.filter((n) => !entry.hidden.includes(n.id)))
  }
  function connect(e) {
    const fields = [e.source, e.target].map(
      (key, n) =>
        tables
          .find((t) => t.tableName === key)
          .columns.find((c) => (n ? 'in' : 'out') + c._id === (n ? e.targetHandle : e.sourceHandle))?.name
    )
    if (fields.some((v) => !v)) return
    link([...manual, { ...e, id: crypto.randomUUID(), label: '逻辑', data: { logical: true, fields } }])
    update(true)
  }
  async function download(ext) {
    if (!ext || !shown.length) return
    pending('正在导出关系图 · ' + ext.toUpperCase())
    try {
      const { toPng, toSvg } = await import('html-to-image')
      const bounds = getNodesBounds(shown.map((n) => ({ ...n, measured: { width, height: heightOf(n) } })))
      const scale = Math.min(1, 6000 / Math.max(bounds.width, bounds.height, 1))
      const w = Math.ceil(bounds.width * scale + 60),
        h = Math.ceil(bounds.height * scale + 60)
      const viewport = canvas.current.querySelector('.react-flow__viewport')
      const opts = {
        width: w,
        height: h,
        pixelRatio: 1,
        skipFonts: true,
        backgroundColor: getComputedStyle(canvas.current).backgroundColor,
        style: {
          transform:
            'translate(' +
            (30 - bounds.x * scale) +
            'px,' +
            (30 - bounds.y * scale) +
            'px) scale(' +
            scale +
            ')',
          transformOrigin: 'top left'
        }
      }
      let url = await (ext === 'svg' ? toSvg : toPng)(viewport, opts)
      if (ext === 'pdf') {
        const { jsPDF } = await import('jspdf')
        const pdf = new jsPDF({ orientation: w > h ? 'landscape' : 'portrait', unit: 'pt', format: [w, h] })
        pdf.addImage(url, 'PNG', 0, 0, w, h)
        url = pdf.output('datauristring')
      }
      const content = url.includes(';base64,')
        ? url.split(',')[1]
        : btoa(unescape(encodeURIComponent(decodeURIComponent(url.slice(url.indexOf(',') + 1)))))
      const r = await backend.tools.saveImage(name + '.' + ext, content)
      if (!r.success && !r.canceled) throw Error(r.message)
      showExportResult(r)
    } catch (e) {
      job.setError(e.message)
    } finally {
      pending('')
    }
  }
  useCommands(tools.active, { save, saveTool: save })
  useSaveShortcut(tools.active, save)
  function open(design, tableName = focus) {
    const conn = useConnectionStore.getState().connections.find((c) => c.id === source.connectionId)
    const table = db.tables.find((t) => t.name === tableName)
    if (!conn || !db.database || !table) {
      job.setError('连接、数据库或表已不可用，请重新生成关系图')
      return
    }
    const action = design
      ? useTableDesignerTabsStore.getState().designTable
      : useTableDataTabsStore.getState().openTableData
    action(conn, db.database, { ...table, schemaName: db.schemaName })
  }
  return (
    <div className="wb-page wb-studio">
      {confirmDialog}
      <ToolProgress job={job} db={db} pending={activity} waiting={layouts.loading && '加载已保存布局'} />
      <ToolError>{db.error || layouts.error}</ToolError>
      <fieldset className="wb-line wb-dbs" disabled={busy || job.busy}>
        <DatabaseFields db={db} disabled={busy || job.busy || !!tools.dirty} />
        <button className="wb-primary" disabled={!db.ready} onClick={load}>
          生成关系图
        </button>
        {!!tables.length && (
          <small>
            {shown.length} / {tables.length} 张表 · {edges.length} 条关系
          </small>
        )}
      </fieldset>
      {!!tables.length ? (
        <>
          <fieldset className="wb-line studio-tools" disabled={busy || job.busy}>
            <button
              title="表列表"
              aria-label="表列表"
              aria-pressed={sidebar}
              onClick={() => toggleSidebar(!sidebar)}
            >
              <SidebarSimple />
            </button>
            <button
              disabled={!shown.length}
              onClick={() => {
                update(true)
                void arrange()
              }}
            >
              自动布局
            </button>
            <button disabled={!shown.length} onClick={() => view(shown, '', true)}>
              <ArrowsOut />
              查看全图
            </button>
            <button title="恢复原始大小" disabled={!shown.length} onClick={() => flow.current?.zoomTo(1)}>
              {zoom}%
            </button>
            <Check value={compact} set={changeFields}>
              关键字段
            </Check>
            <input
              className="er-name"
              aria-label="布局名称"
              value={name}
              onChange={(e) => rename(e.target.value)}
            />
            <button onClick={save}>
              <FloppyDisk />
              保存布局
            </button>
            <select
              aria-label="打开布局"
              value=""
              onChange={async (e) => {
                const item = layouts.rows.find((l) => l.id === e.target.value)
                if (!tools.dirty || (await confirm({ title: '切换布局', message: '确定放弃未保存的布局？' })))
                  restore(item)
              }}
            >
              <option value="">打开布局</option>
              {layouts.rows.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.title}
                </option>
              ))}
            </select>
            <select
              disabled={busy || !shown.length}
              value=""
              onChange={(e) => download(e.target.value)}
              aria-label="导出关系图"
            >
              <option value="">导出</option>
              <option value="png">PNG</option>
              <option value="svg">SVG</option>
              <option value="pdf">PDF</option>
            </select>
          </fieldset>
          <section className="wb-graph wb-fill" data-sidebar={sidebar}>
            {sidebar && (
              <aside>
                <div className="studio-title">
                  <strong>数据表</strong>
                  <small>{matches.length}</small>
                  <button disabled={busy || !hidden.length} onClick={() => changeVisible([])}>
                    全部显示
                  </button>
                </div>
                <ToolSearch value={search} onChange={setSearch} placeholder="搜索表或字段" />
                <div className="studio-list">
                  {!matches.length && <small>没有匹配的数据表</small>}
                  {matches.map(({ tableName: id, columns }) => (
                    <div className="studio-row" key={id} data-active={id === focus}>
                      <input
                        type="checkbox"
                        aria-label={'显示 ' + id}
                        checked={!excluded.has(id)}
                        disabled={busy}
                        onChange={(e) => {
                          if (e.target.checked) locate(id)
                          else {
                            hide([...hidden, id])
                            if (id === focus) select('')
                            update(true)
                          }
                        }}
                      />
                      <button disabled={busy} title={id} onClick={() => locate(id)}>
                        <span>{id}</span>
                        <small>{columns.length}</small>
                      </button>
                    </div>
                  ))}
                </div>
                {current && (
                  <div className="er-details">
                    <strong>{focus}</strong>
                    <div className="wb-line">
                      <button onClick={() => open(false)}>数据</button>
                      <button onClick={() => open(true)}>设计表</button>
                      <button
                        disabled={busy || !selectedEdges.length}
                        onClick={() =>
                          changeVisible(tables.map((t) => t.tableName).filter((id) => !related.has(id)))
                        }
                      >
                        只看关联表
                      </button>
                    </div>
                    <details key={focus + query} open={!!query && !!matchingFields.length}>
                      <summary>字段（{matchingFields.length}）</summary>
                      {matchingFields.map((c) => (
                        <div className="er-field" key={c._id}>
                          <span>{c.name}</span>
                          <small>{c.typeDefinition || c.type}</small>
                        </div>
                      ))}
                    </details>
                    {!selectedEdges.length && <small>未发现关联关系</small>}
                    {selectedEdges.map((e) => (
                      <button
                        key={e.id}
                        disabled={busy}
                        title={e.data?.title}
                        onClick={() => locate(e.source === focus ? e.target : e.source)}
                      >
                        {e.source} → {e.target} · {e.label}
                      </button>
                    ))}
                  </div>
                )}
              </aside>
            )}
            <div ref={canvas} className="wb-flow">
              <ReactFlow
                nodes={shown}
                edges={edges}
                onNodesChange={onNodesChange}
                onConnect={connect}
                nodeTypes={nodeTypes}
                onInit={(f) => {
                  flow.current = f
                }}
                onMoveEnd={(_, v) => setZoom(Math.round(v.zoom * 100))}
                minZoom={0.01}
                nodesDraggable={!busy}
                nodesConnectable={!busy}
                deleteKeyCode={null}
                onNodeDragStop={() => update(true)}
                onNodeClick={(_, n) => select(n.id)}
                onNodeDoubleClick={(_, n) => open(false, n.id)}
                onPaneClick={() => select('')}
                onEdgeDoubleClick={(_, e) => {
                  if (e.data?.logical) {
                    link(manual.filter((l) => l.id !== e.id))
                    update(true)
                  }
                }}
              >
                <Background gap={22} size={1.2} color="var(--primary-border)" />
                <Controls showInteractive={false} showFitView={false} />
                {shown.length > 5 && <MiniMap pannable zoomable style={{ width: 132, height: 84 }} />}
              </ReactFlow>
              {!shown.length && (
                <button className="er-restore" disabled={busy} onClick={() => changeVisible([])}>
                  显示全部表
                </button>
              )}
            </div>
          </section>
          <div className="er-legend">
            <span>实线 · 数据库外键</span>
            <span>虚线 · 本地关系</span>
            <small>拖动字段端点创建关系，双击虚线移除</small>
          </div>
        </>
      ) : (
        <ToolEmpty
          icon={FlowArrow}
          title="选择数据库，生成交互式关系图"
          hint="实线为数据库外键，虚线为本地逻辑关系。超过 80 张表时初始显示前 80 张。"
        />
      )}
      {exportDialog}
    </div>
  )
}
