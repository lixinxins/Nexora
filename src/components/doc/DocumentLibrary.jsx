import { isTauri, convertFileSrc } from '@tauri-apps/api/core'
import { hasOpenOverlay } from '../../stores/useOverlayStore'
import { useEffect, useRef, useMemo, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Plus,
  FolderPlus,
  Folder,
  FolderOpen,
  Star,
  PushPin,
  List,
  Rows,
  SquaresFour,
  SidebarSimple,
  Trash,
  PencilSimple,
  ArrowRight,
  Copy,
  Tag,
  MagnifyingGlass,
  CaretRight,
  Clock,
  FilePlus,
  ArrowCounterClockwise,
  X,
  FileSql,
  FileText,
  DotsThree,
  BookOpen
} from '@phosphor-icons/react'
import { useDocTabsStore as useDocs } from '../../stores/tabs/useDocTabs'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useTerminalTabsStore } from '../../stores/tabs/useTerminalTabs'
import { useDatabaseTabsStore } from '../../stores/tabs/useDatabaseTabs'
import { useTableDataTabsStore } from '../../stores/tabs/useTableDataTabs'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { useToast } from '../../contexts/ToastContext'
import { useInputDialog } from '../InputDialog'
import { useConfirmDialog } from '../ConfirmDialog'
import SidebarMenu from '../sidebar/SidebarMenu'
import { action, divider, dangerous } from '../sidebar-menu/actions'
import { useGlobalCloseMenu } from '../../hooks/useGlobalCloseMenu'
import { backend } from '@/services/backend'
import { library, searchBodies, loadDocument } from './document-storage'
import { sections, createDoc, store, useFolders } from './LibraryNav'
import DocumentIcon from './DocumentIcon'
import { DOCUMENT_TEMPLATES } from './markdown-utils'

const kind = (d) => d.ext?.toUpperCase() || d.fileName?.split('.').pop().toUpperCase() || 'MD'
const date = (t) =>
  t
    ? new Date(t).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '—'
const size = (d) =>
  d.fileSize == null
    ? (d.content?.length ?? d.chars ?? 0) + ' 字'
    : d.fileSize < 1024
      ? d.fileSize + ' B'
      : d.fileSize < 1048576
        ? Math.ceil(d.fileSize / 1024) + ' KB'
        : (d.fileSize / 1048576).toFixed(1) + ' MB'
const dirty = (d) => (d.content === undefined ? d.dirty : d.filePath && d.content !== d.savedContent)
const status = (d) => (!d.filePath ? '草稿' : dirty(d) ? '未写入磁盘' : '本地文件')
const remote = (c) => ['RDP', 'SSH'].includes(c.engine)
export function sendSql(sql, c, db) {
  useQueryTabsStore
    .getState()
    .openQueryWithSql(c.id, db || c.defaultDatabase || c.databases?.[0]?.name || '', sql, [c])
}
function Resources({ doc, patch }) {
  const connections = useConnectionStore((s) => s.connections)
  const { showToast } = useToast()
  const links = doc.links || []
  function update(i, data) {
    patch([doc.id], { links: links.map((l, n) => (i === n ? { ...l, ...data } : l)) })
  }
  return (
    <>
      <h4>关联资源</h4>
      {links.map((link, i) => {
        const c = connections.find((c) => c.id === link.id)
        const db = c?.databases?.find((d) => d.name === link.db)
        return (
          <div className="ld-link" key={i}>
            <div>
              <strong>{c?.name || '连接已移除'}</strong>
              <button
                aria-label="移除关联"
                onClick={() => patch([doc.id], { links: links.filter((_, n) => i !== n) })}
              >
                <X />
              </button>
            </div>
            {c && !remote(c) && (
              <>
                <input
                  placeholder="数据库名称"
                  value={link.db || ''}
                  onChange={(e) => update(i, { db: e.target.value })}
                />
                <input
                  placeholder="Schema（可选）"
                  value={link.schema || ''}
                  onChange={(e) => update(i, { schema: e.target.value })}
                />
                <input
                  placeholder="数据表（可选）"
                  value={link.table || ''}
                  onChange={(e) => update(i, { table: e.target.value })}
                />
              </>
            )}
            {c && (
              <button
                onClick={() => {
                  if (remote(c)) return useTerminalTabsStore.getState().openSshTerminal(c, 'open')
                  if (!db || !c.open) return showToast('info', '请先连接数据库，并确认数据库名称')
                  if (link.table)
                    useTableDataTabsStore
                      .getState()
                      .openTableData(c, db, { name: link.table, schemaName: link.schema || undefined })
                  else
                    useDatabaseTabsStore
                      .getState()
                      .openDatabaseOverview(c, db, { schemaName: link.schema || undefined })
                }}
              >
                <ArrowRight />
                打开{remote(c) ? c.engine : link.table ? '数据表' : '数据库'}
              </button>
            )}
            {c && !remote(c) && kind(doc) === 'SQL' && (
              <button onClick={async () => sendSql((await store().full(doc.id)).content, c, link.db)}>
                发送到查询编辑器
              </button>
            )}
          </div>
        )
      })}
      <select
        value=""
        onChange={(e) => {
          const c = connections.find((c) => String(c.id) === e.target.value)
          if (c)
            patch([doc.id], {
              links: [...links, { id: c.id, db: c.defaultDatabase || c.databases?.[0]?.name || '' }]
            })
        }}
      >
        <option value="">＋ 关联数据库、SSH 或 RDP</option>
        {connections.map((c) => (
          <option value={c.id} key={c.id}>
            {c.engine} · {c.name}
          </option>
        ))}
      </select>
    </>
  )
}
function Detail({ doc, close }) {
  const { patch, options } = store()
  const [sample, set] = useState('')
  useEffect(() => {
    let live = true
    loadDocument(doc)
      .then((d) => {
        if (live) set(d?.content?.slice(0, 800) || '')
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [doc.id])
  return (
    <aside className="ld-detail">
      <header>
        文档详情
        <button aria-label="关闭详情" onClick={close}>
          <X />
        </button>
      </header>
      <DocumentIcon kind={doc.kind} />
      <h3>{doc.title}</h3>
      <button className="primary" onClick={() => store().reopenDoc(doc.id)}>
        打开文档
      </button>
      {sample && <pre>{sample}</pre>}
      <dl>
        {Object.entries({
          类型: kind(doc),
          大小: size(doc),
          状态: status(doc),
          历史版本: doc.revisions?.length ?? doc.versionCount ?? 0,
          创建: date(doc.createdAt),
          修改: date(doc.updatedAt),
          访问: date(doc.lastOpened)
        }).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {doc.filePath && (
        <button title={doc.filePath} onClick={() => backend.showItemInFolder(doc.filePath)}>
          <FolderOpen />
          在文件夹中显示
        </button>
      )}
      <h4>所在文件夹</h4>
      <select value={doc.folder || ''} onChange={(e) => patch([doc.id], { folder: e.target.value })}>
        <option value="">未分组</option>
        {options.folders.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <h4>标签</h4>
      <input
        placeholder="用逗号分隔"
        key={doc.tags?.join()}
        defaultValue={doc.tags?.join('，')}
        onBlur={(e) =>
          patch([doc.id], {
            tags: [
              ...new Set(
                e.target.value
                  .split(/[,，]/)
                  .map((t) => t.trim())
                  .filter(Boolean)
              )
            ]
          })
        }
      />
      <h4>描述</h4>
      <textarea
        placeholder="添加说明…"
        defaultValue={doc.description}
        onBlur={(e) => patch([doc.id], { description: e.target.value })}
      />
      <Resources doc={doc} patch={patch} />
    </aside>
  )
}
function RowsView({ items, mode, render }) {
  const parent = useRef(null)
  const [width, set] = useState(800)
  useEffect(() => {
    const obs = new ResizeObserver(([e]) => set(e.contentRect.width))
    obs.observe(parent.current)
    return () => obs.disconnect()
  }, [])
  const cols = mode === 'grid' ? Math.max(1, Math.floor(width / 195)) : 1
  const height = mode === 'grid' ? 130 : mode === 'compact' ? 33 : 52
  const virtual = useVirtualizer({
    count: Math.ceil(items.length / cols),
    getScrollElement: () => parent.current,
    estimateSize: () => height,
    overscan: 6
  })
  useEffect(() => {
    virtual.measure()
  }, [cols, height])
  return (
    <div className={'ld-scroll ' + mode} ref={parent}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((row) => (
          <div
            key={row.index}
            style={{
              position: 'absolute',
              top: row.start,
              height,
              width: '100%',
              display: 'grid',
              gridTemplateColumns: 'repeat(' + cols + ',minmax(0,1fr))'
            }}
          >
            {items.slice(row.index * cols, (row.index + 1) * cols).map(render)}
          </div>
        ))}
      </div>
    </div>
  )
}
export default function DocumentLibrary() {
  const { documents, options, patch, view, query, library: go, hydrated, setOption, storageError } = useDocs()
  const { folder, inputDialog: folderDialog } = useFolders()
  const { showInputDialog, inputDialog } = useInputDialog()
  const { confirm, confirmDialog } = useConfirmDialog()
  const { showToast } = useToast()
  const [ids, select] = useState([])
  const [filter, type] = useState('')
  const [sort, order] = useState('updatedAt')
  const [reverse, flip] = useState(false)
  function sortBy(key) {
    flip(key === sort ? !reverse : false)
    order(key)
  }
  const [scope, limit] = useState('')
  const [history, remember] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('nx.document-search') || '[]')
    } catch {
      return []
    }
  })
  function saveSearch() {
    if (!query.trim()) return
    const values = [query.trim(), ...history.filter((q) => q !== query.trim())].slice(0, 10)
    remember(values)
    localStorage.setItem('nx.document-search', JSON.stringify(values))
  }

  const [exporting, working] = useState(false)
  const [info, details] = useState(false)
  const [menu, context] = useState(null)
  const [hits, results] = useState({})
  const [searching, busy] = useState(false)
  const mode = options.mode || 'list'
  const trash = view === 'trash',
    home = view === 'home' && !query
  const folders = options.folders
  const current = folders.find((f) => f.id === view)
  const resource = useDocs((s) => s.resource)
  const title =
    view === 'resource'
      ? resource?.name + ' · 关联文档'
      : current?.name || sections.find((s) => s[0] === view)?.[1] || view.slice(4)
  const trail = []
  for (let f = current; f && !trail.includes(f); f = folders.find((p) => p.id === f.parent)) trail.unshift(f)
  const selected = documents.find((d) => d.id === ids[0])
  const target = documents.find((d) => d.id === menu?.id)
  const newDocs = () => window.dispatchEvent(new Event('nx-open-documents'))
  const setQuery = (query) => useDocs.setState({ query })
  useGlobalCloseMenu(!!menu, () => context(null), '.ld-menu')
  useEffect(() => {
    select([])
    type('')
    limit('')
    flip(false)
    order('updatedAt')
    context(null)
  }, [view, resource])
  useEffect(() => {
    let live = true
    results({})
    busy(!!query.trim())
    if (!query.trim()) return
    const timer = setTimeout(async () => {
      try {
        const matches = await searchBodies(query.trim(), documents)
        if (live) results(matches)
      } catch (e) {
        if (live) showToast('error', e.message)
      } finally {
        if (live) busy(false)
      }
    }, 220)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, documents])
  const docs = useMemo(() => {
    const term = query.toLowerCase().trim()
    return documents
      .filter((d) => {
        if (!!d.trashedAt !== trash) return false
        if (
          view === 'resource' &&
          !d.links?.some(
            (l) =>
              l.id === resource?.id &&
              (!resource.db || l.db === resource.db) &&
              (!resource.table || l.table === resource.table) &&
              (!resource.schema || l.schema === resource.schema)
          )
        )
          return false
        if (
          (view === 'favorites' && !d.favorite) ||
          (view === 'recent' && !d.lastOpened) ||
          (view === 'drafts' && d.filePath) ||
          (view.startsWith('tag:') && !d.tags?.includes(view.slice(4))) ||
          (current && d.folder !== view)
        )
          return false
        if (filter && filter !== kind(d)) return false
        if (
          (scope === 'day' && Date.now() - d.updatedAt > 86400000) ||
          (scope === 'week' && Date.now() - d.updatedAt > 604800000) ||
          (scope === 'large' && !(d.fileSize >= 1048576)) ||
          (scope === 'favorite' && !d.favorite) ||
          (scope === 'linked' && !d.links?.length) ||
          (scope === 'dirty' && !dirty(d))
        )
          return false
        return (
          !term ||
          hits[d.id] ||
          term
            .split(/\s+/)
            .every((t) =>
              [d.title, d.filePath, d.description, ...(d.tags || [])].some((v) =>
                v?.toLowerCase().includes(t)
              )
            )
        )
      })
      .sort((a, b) => {
        const field = home
          ? 'lastOpened'
          : sort === 'updatedAt'
            ? view === 'recent'
              ? 'lastOpened'
              : trash
                ? 'trashedAt'
                : sort
            : sort
        const compared =
          field === 'title'
            ? a.title.localeCompare(b.title, 'zh-CN')
            : field === 'type'
              ? kind(a).localeCompare(kind(b))
              : (b[field] || 0) - (a[field] || 0)
        return (
          (field !== 'lastOpened' && Number(!!b.pinned) - Number(!!a.pinned)) ||
          (reverse ? -compared : compared)
        )
      })
  }, [documents, view, filter, query, hits, sort, resource, scope, reverse, home, trash, current])
  useEffect(() => {
    if (!ids.length || searching) return
    const visible = new Set(docs.map((d) => d.id))
    if (ids.some((id) => !visible.has(id))) select(ids.filter((id) => visible.has(id)))
  }, [docs, ids, searching])
  function clear() {
    select([])
    context(null)
  }
  function open(d) {
    if (query) saveSearch()
    if (!trash) store().reopenDoc(d.id, hits[d.id]?.line)
  }
  async function rename(d) {
    const title = await showInputDialog({
      title: '重命名文档',
      message: '仅修改文档库中的显示名称',
      defaultValue: d.title
    })
    if (title) patch([d.id], { title })
  }
  async function remove(keys) {
    if (
      !(await confirm({
        title: trash ? '永久移除记录' : '移至回收站',
        message: '确定处理 ' + keys.length + ' 项文档？',
        detail: trash
          ? '草稿和历史版本将永久删除，磁盘原件不受影响。'
          : '可以在回收站恢复，磁盘原件不受影响。',
        confirmLabel: trash ? '永久移除' : '移至回收站'
      }))
    )
      return
    if (trash) {
      for (const id of keys) await store().deleteDoc(id)
    } else store().moveToTrash(keys)
    clear()
  }
  async function exportSelection() {
    working(true)
    try {
      const idsToExport = ids.slice()
      for (const id of idsToExport) {
        const status = store().draftStatus[id]
        if (status === 'saving' || status === 'error') throw Error('请在草稿保存成功后导出')
      }
      const result = await library('export', { ids: idsToExport })
      if (result)
        showToast(
          result.errors.length ? 'error' : 'success',
          '已导出 ' +
            result.saved +
            ' 项' +
            (result.errors.length ? '，跳过 ' + result.errors.length + ' 项。' + result.errors[0] : '')
        )
    } catch (e) {
      showToast('error', e.message)
    } finally {
      working(false)
    }
  }
  async function unlink() {
    if (
      !(await confirm({
        title: '解除目录关联',
        message: '停止扫描“' + current.name + '”？',
        detail: '文档库已有记录和磁盘原文件将保留。',
        confirmLabel: '解除关联'
      }))
    )
      return
    try {
      await library('unlink', { rootToken: current.rootToken })
      setOption(
        'folders',
        folders.map((f) => (f.id === current.id ? { ...f, rootToken: null } : f))
      )
    } catch (e) {
      showToast('error', e.message)
    }
  }
  async function tag(keys) {
    const name = await showInputDialog({ title: '添加标签', placeholder: '标签名称' })
    if (name) patch(keys, (d) => ({ tags: [...new Set([...(d.tags || []), name])] }))
  }
  async function duplicate(d, template = false) {
    const full = await store().full(d.id)
    if (template) {
      await setOption('templates', [
        ...(options.templates || []),
        { name: d.title, content: full.content, description: '我的模板', id: crypto.randomUUID(), ext: d.ext }
      ])
      go('templates')
    } else
      createDoc(d.ext || 'md', d.title + ' 副本', full.content, {
        folder: d.folder,
        tags: d.tags,
        kind: d.kind || 'markdown'
      })
  }
  const actions =
    target && !trash
      ? [
          action('open', '打开文档', ArrowRight, () => open(target)),
          action('detail', '文档详情与关联', SidebarSimple, () => details(true)),
          action('star', target.favorite ? '取消收藏' : '收藏', Star, () =>
            patch(ids, { favorite: !target.favorite })
          ),
          action('pin', target.pinned ? '取消置顶' : '置顶', PushPin, () =>
            patch(ids, { pinned: !target.pinned })
          ),
          action('tag', '添加标签', Tag, () => tag(ids)),
          action('rename', '重命名', PencilSimple, () => rename(target)),
          ...(!target.kind || ['markdown', 'code'].includes(target.kind)
            ? [
                action('dup', '创建副本', Copy, () => duplicate(target)),
                action('template', '保存为模板', FilePlus, () => duplicate(target, true))
              ]
            : []),
          action('name', '复制名称', Copy, () => navigator.clipboard.writeText(target.title)),
          ...(target.filePath
            ? [
                action('path', '复制路径', Copy, () => navigator.clipboard.writeText(target.filePath)),
                action('finder', '在文件夹中显示', FolderOpen, () =>
                  backend.showItemInFolder(target.filePath)
                ),
                action('external', '使用系统应用打开', ArrowRight, () => backend.openPath(target.filePath))
              ]
            : []),
          divider('d'),
          action('trash', '移至回收站', Trash, () => remove(ids), dangerous)
        ]
      : []
  useEffect(() => {
    const onKey = (e) => {
      if (
        e.target.closest('input,textarea,select,[contenteditable],dialog') ||
        hasOpenOverlay()
      )
        return
      if (e.key === 'Escape') {
        clear()
        details(false)
      }
      if (!selected || trash) return
      if (e.key === ' ') {
        e.preventDefault()
        details(!info)
      }
      if (e.key === 'Enter') open(selected)
      if (e.key === 'F2') rename(selected)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  function row(d) {
    const checked = ids.includes(d.id)
    const toggle = () => select(checked ? ids.filter((i) => i !== d.id) : [...ids, d.id])
    const show = (e) => {
      if (trash) return
      e.preventDefault()
      e.stopPropagation()
      select([d.id])
      context({ id: d.id, x: e.clientX, y: e.clientY })
    }
    return (
      <div
        key={d.id}
        className={'ld-row ' + (checked ? 'selected' : '')}
        draggable={!trash}
        onDragStart={(e) => e.dataTransfer.setData('nx-docs', (checked ? ids : [d.id]).join(','))}
        onClick={(e) => {
          if (e.shiftKey && ids.length) {
            const a = docs.findIndex((x) => x.id === ids[0]),
              b = docs.indexOf(d)
            if (a >= 0) {
              select(docs.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id))
              return
            }
          }
          if (e.metaKey || e.ctrlKey) toggle()
          else select([d.id])
        }}
        onDoubleClick={() => open(d)}
        onContextMenu={show}
      >
        <input
          type="checkbox"
          aria-label={'选择 ' + d.title}
          checked={checked}
          onChange={toggle}
          onClick={(e) => e.stopPropagation()}
        />
        <div className="ld-name" data-type={kind(d)}>
          {!home && mode === 'grid' && d.kind === 'image' && d.fileToken ? (
            <img loading="lazy" alt="" src={convertFileSrc(d.fileToken, 'nxdoc')} />
          ) : (
            <DocumentIcon kind={d.kind} />
          )}
          <div>
            <strong title={d.filePath || d.title}>
              {d.pinned && <PushPin weight="fill" />}
              {d.title}
            </strong>
            <small>
              {hits[d.id]
                ? '第 ' + hits[d.id].line + ' 行 · ' + hits[d.id].text
                : (d.tags || []).map((t) => '#' + t).join('  ') ||
                  folders.find((f) => f.id === d.folder)?.name ||
                  status(d)}
            </small>
          </div>
        </div>
        <span>{kind(d)}</span>
        <span>{size(d)}</span>
        <span>{date(trash ? d.trashedAt : home || view === 'recent' ? d.lastOpened : d.updatedAt)}</span>
        {!trash && (
          <button
            aria-label="收藏"
            onClick={(e) => {
              e.stopPropagation()
              patch([d.id], { favorite: !d.favorite })
            }}
          >
            <Star weight={d.favorite ? 'fill' : 'regular'} color={d.favorite ? '#dc951c' : undefined} />
          </button>
        )}
        {!trash && (
          <button aria-label="更多操作" onClick={show}>
            <DotsThree />
          </button>
        )}
      </div>
    )
  }
  const templates = [...DOCUMENT_TEMPLATES, ...(options.templates || [])]
  const children = folders.filter((f) => f.parent === (current?.id || ''))
  const pinned = docs.filter((d) => d.pinned).slice(0, 4)
  const drafts = docs.filter((d) => !d.filePath).slice(0, 3)
  return (
    <div className="doc-workspace-container active ld-library">
      <header className="ld-toolbar">
        <strong>
          {current ? (
            <>
              <button onClick={() => go('all')}>全部文档</button>
              {trail.map((f) => (
                <span key={f.id}>
                  <CaretRight />
                  <button onClick={() => go(f.id)}>{f.name}</button>
                </span>
              ))}
            </>
          ) : (
            title
          )}
        </strong>
        {view !== 'templates' && (
          <label>
            <MagnifyingGlass />
            <input
              aria-label="搜索名称、正文和标签"
              className="lib-query"
              list="nx-search-history"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  saveSearch()
                  if (docs.length === 1) open(docs[0])
                }
              }}
              placeholder="搜索名称、正文、标签…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                clear()
              }}
            />
            <datalist id="nx-search-history">
              {history.map((q) => (
                <option key={q}>{q}</option>
              ))}
            </datalist>
            {query && (
              <button onClick={() => setQuery('')}>
                <X />
              </button>
            )}
          </label>
        )}
        <button onClick={newDocs}>
          <FolderOpen />
          导入
        </button>
        <button
          className="primary"
          onClick={() => createDoc('md', null, '', view === 'resource' ? { links: [resource] } : {})}
        >
          <Plus />
          新建文档
        </button>
      </header>
      {storageError && <p role="alert">{storageError}</p>}
      <div className="ld-body">
        <div className="ld-main">
          {!hydrated ? (
            <p>正在恢复文档库…</p>
          ) : view === 'templates' ? (
            <div className="ld-home">
              <h3>从模板创建</h3>
              <div className="ld-cards">
                {templates.map((t, i) => (
                  <div key={i}>
                    <button
                      onClick={() =>
                        createDoc(
                          t.ext || 'md',
                          t.name,
                          t.content
                            .replaceAll('{{日期}}', new Date().toLocaleDateString())
                            .replaceAll('{{时间}}', new Date().toLocaleTimeString())
                            .replaceAll('{{文档名称}}', t.name)
                        )
                      }
                    >
                      <FileText />
                      <strong>{t.name}</strong>
                      <small>{t.description}</small>
                    </button>
                    {t.id && (
                      <button
                        onClick={() =>
                          setOption(
                            'templates',
                            options.templates.filter((v) => v.id !== t.id)
                          )
                        }
                      >
                        移除模板
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : home ? (
            <div className="ld-home">
              <h3>快捷创建</h3>
              <div className="ld-shortcuts">
                <button onClick={() => createDoc()}>
                  <FilePlus />
                  空白文档
                </button>
                <button onClick={() => createDoc('sql')}>
                  <FileSql />
                  SQL 脚本
                </button>
                {templates
                  .filter((t) => ['接口文档', '部署手册'].includes(t.name))
                  .map((t) => (
                    <button key={t.name} onClick={() => createDoc('md', t.name, t.content)}>
                      <BookOpen />
                      {t.name}
                    </button>
                  ))}
                <button onClick={() => go('templates')}>
                  更多模板
                  <CaretRight />
                </button>
              </div>
              {pinned.length > 0 && (
                <>
                  <h3>置顶文档</h3>
                  <div className="ld-cards">
                    {pinned.map((d) => (
                      <button key={d.id} onClick={() => open(d)}>
                        <DocumentIcon kind={d.kind} />
                        <strong>{d.title}</strong>
                        <small>
                          {status(d)} · {date(d.updatedAt)}
                        </small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <h3>
                <Clock />
                最近访问
                <button onClick={() => go('recent')}>
                  查看全部
                  <CaretRight />
                </button>
              </h3>
              {docs
                .filter((d) => d.lastOpened)
                .slice(0, 8)
                .map(row)}
              {!docs.some((d) => d.lastOpened) && <p>打开本地文件或新建文档，最近访问的内容会显示在这里。</p>}
              {drafts.length > 0 && (
                <>
                  <h3>
                    我的草稿
                    <button onClick={() => go('drafts')}>
                      查看全部
                      <CaretRight />
                    </button>
                  </h3>
                  {drafts.map(row)}
                </>
              )}
            </div>
          ) : (
            <>
              <div className="ld-controls">
                {ids.length ? (
                  <>
                    <strong>已选 {ids.length} 项</strong>
                    {trash ? (
                      <button
                        onClick={() => {
                          patch(ids, { trashedAt: null })
                          clear()
                        }}
                      >
                        <ArrowCounterClockwise />
                        恢复
                      </button>
                    ) : (
                      <>
                        <select
                          value=""
                          onChange={(e) => {
                            patch(ids, { folder: e.target.value === 'root' ? '' : e.target.value })
                            clear()
                          }}
                        >
                          <option disabled value="">
                            移动到…
                          </option>
                          <option value="root">未分组</option>
                          {folders.map((f) => (
                            <option value={f.id} key={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                        {isTauri() && (
                          <button disabled={exporting} onClick={exportSelection}>
                            {exporting ? '正在导出…' : '导出'}
                          </button>
                        )}
                        <button onClick={() => tag(ids)}>
                          <Tag />
                          标签
                        </button>
                        <button onClick={() => patch(ids, { favorite: true })}>
                          <Star />
                          收藏
                        </button>
                      </>
                    )}
                    <button onClick={() => remove(ids)}>
                      <Trash />
                      {trash ? '永久移除' : '回收站'}
                    </button>
                    <button onClick={clear}>取消</button>
                  </>
                ) : (
                  <>
                    {!trash && (
                      <button onClick={() => folder(current?.id)}>
                        <FolderPlus />
                        新建文件夹
                      </button>
                    )}
                    {current && (
                      <>
                        <button title="重命名" onClick={() => folder(current.parent, current)}>
                          <PencilSimple />
                        </button>
                        {current.rootToken && (
                          <>
                            <button
                              onClick={() =>
                                window.dispatchEvent(new CustomEvent('nx-scan-root', { detail: current }))
                              }
                            >
                              扫描新增文件
                            </button>
                            <button onClick={unlink}>解除关联</button>
                          </>
                        )}
                        {!current.rootToken &&
                          !children.length &&
                          !documents.some((d) => d.folder === view) && (
                            <button
                              onClick={() => {
                                setOption(
                                  'folders',
                                  folders.filter((f) => f.id !== view)
                                )
                                go('all')
                              }}
                            >
                              删除空文件夹
                            </button>
                          )}
                      </>
                    )}
                    <select
                      value={filter}
                      onChange={(e) => {
                        type(e.target.value)
                        clear()
                      }}
                    >
                      <option value="">全部类型</option>
                      {[...new Set(documents.map(kind))].map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                    <select aria-label="筛选条件" value={scope} onChange={(e) => limit(e.target.value)}>
                      <option value="">筛选</option>
                      <option value="day">24 小时内修改</option>
                      <option value="week">7 天内修改</option>
                      <option value="large">不小于 1 MB</option>
                      <option value="favorite">已收藏</option>
                      <option value="linked">已关联资源</option>
                      <option value="dirty">待写入磁盘</option>
                    </select>
                    {!trash && view !== 'recent' && (
                      <select value={sort} onChange={(e) => sortBy(e.target.value)}>
                        <option value="updatedAt">最近修改</option>
                        <option value="title">按名称</option>
                        <option value="type">文件类型</option>
                        <option value="fileSize">文件大小</option>
                        <option value="createdAt">创建时间</option>
                      </select>
                    )}
                    <i />
                    {[
                      ['list', List, '列表'],
                      ['compact', Rows, '紧凑'],
                      ['grid', SquaresFour, '网格']
                    ].map(([k, I, t]) => (
                      <button
                        key={k}
                        title={t}
                        className={mode === k ? 'on' : ''}
                        onClick={() => setOption('mode', k)}
                      >
                        <I />
                      </button>
                    ))}
                  </>
                )}
                {!trash && (
                  <button
                    className={info ? 'on' : ''}
                    onClick={() => {
                      if (!selected && docs.length) select([docs[0].id])
                      details(!info)
                    }}
                  >
                    <SidebarSimple />
                    详情
                  </button>
                )}
              </div>
              {(current || view === 'all') && !query && !!children.length && (
                <div className="ld-children">
                  {children.map((f) => (
                    <button key={f.id} onClick={() => go(f.id)}>
                      <Folder weight="duotone" />
                      {f.name}
                    </button>
                  ))}
                </div>
              )}
              {mode !== 'grid' && (
                <div className="ld-row ld-heading">
                  <input
                    aria-label="全选"
                    type="checkbox"
                    checked={!!docs.length && ids.length === docs.length}
                    onChange={(e) => select(e.target.checked ? docs.map((d) => d.id) : [])}
                  />
                  {[
                    ['title', '名称'],
                    ['type', '类型'],
                    ['fileSize', '大小'],
                    ['updatedAt', trash ? '移除时间' : view === 'recent' ? '访问时间' : '修改时间']
                  ].map(([k, label]) => (
                    <span key={k}>
                      <button onClick={() => sortBy(k)}>
                        {label}
                        {sort === k ? (['title', 'type'].includes(k) !== reverse ? ' ↑' : ' ↓') : ''}
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {!docs.length ? (
                <p className="ld-empty">
                  {searching
                    ? '正在检索正文…'
                    : query
                      ? '没有匹配的文档'
                      : trash
                        ? '回收站为空'
                        : '这里还没有文档'}
                </p>
              ) : (
                <RowsView key={view + filter + query} items={docs} mode={mode} render={row} />
              )}
            </>
          )}
        </div>
        {info && !trash && selected ? (
          <Detail key={selected.id} doc={selected} close={() => details(false)} />
        ) : null}
      </div>
      <footer>
        {docs.length} 项　{ids.length ? '已选择 ' + ids.length + ' 项' : ''}
        <span>
          {searching ? '正在检索正文…' : trash ? '永久移除不会删除磁盘原件' : '单击选择　双击打开　空格预览'}
        </span>
      </footer>
      {menu && target && (
        <SidebarMenu
          menu={menu}
          className="ld-menu"
          commands={actions}
          onRun={async (command) => {
            context(null)
            try {
              await command.execute()
            } catch (e) {
              showToast('error', e.message)
            }
          }}
        />
      )}
      {inputDialog}
      {folderDialog}
      {confirmDialog}
    </div>
  )
}
