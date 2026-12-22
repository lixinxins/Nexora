import { useState, useEffect } from 'react'
import {
  House,
  ClockCounterClockwise,
  Star,
  Files,
  NotePencil,
  Trash,
  Folder,
  Plus,
  Tag,
  FileText,
  CaretDown,
  CaretRight,
  PushPin,
  FolderOpen,
  FileSql,
  BracketsCurly,
  FilePlus
} from '@phosphor-icons/react'
import { useDocTabsStore as useDocs } from '../../stores/tabs/useDocTabs'
import { useTabStore } from '../../stores/useTabStore'
import { useInputDialog } from '../InputDialog'
import { useToast } from '../../contexts/ToastContext'
import { library } from './document-storage'
import { isTauri } from '@tauri-apps/api/core'
import { hasOpenOverlay } from '../../stores/useOverlayStore'
import './library.css'
export const sections = [
  ['home', '文档首页', House],
  ['recent', '最近访问', ClockCounterClockwise],
  ['favorites', '我的收藏', Star],
  ['all', '全部文档', Files],
  ['drafts', '我的草稿', NotePencil],
  ['templates', '文档模板', FileText],
  ['trash', '回收站', Trash]
]
export const store = () => useDocs.getState()
export function createDoc(ext = 'md', title, content = '', extra = {}) {
  const { view, options, openDocTab } = store()
  openDocTab({
    folder: options.folders.some((f) => f.id === view) ? view : '',
    kind: ext === 'md' ? 'markdown' : 'code',
    title: title || (ext === 'md' ? '未命名文档' : '未命名.' + ext),
    ext,
    content,
    connectionName: '',
    databaseName: '',
    ...extra
  })
}
export function useFolders() {
  const { showInputDialog, inputDialog } = useInputDialog()
  async function folder(parent = '', current) {
    const name = await showInputDialog({
      title: current ? '重命名文件夹' : '新建文件夹',
      message: '文档库中的分组不会改变磁盘目录。',
      defaultValue: current?.name || '',
      placeholder: '文件夹名称',
      confirmLabel: '保存',
      validate: (v) =>
        !v
          ? '请输入名称'
          : store().options.folders.some((f) => f.id !== current?.id && f.parent === parent && f.name === v)
            ? '已存在同名文件夹'
            : ''
    })
    if (!name?.trim()) return
    const item = { ...current, id: current?.id || crypto.randomUUID(), parent, name: name.trim() }
    const { options, setOption, library } = store()
    await setOption(
      'folders',
      current ? options.folders.map((f) => (f.id === item.id ? item : f)) : [...options.folders, item]
    )
    library(item.id)
  }
  return { folder, inputDialog }
}
export function LibraryNav({ search, openFiles, picker, closePicker }) {
  const { view, documents, options, library: go, patch, setOption } = useDocs()
  const active = useTabStore((s) => s.activeWorkspace === null)
  const activeId = useDocs((s) => s.activeDocId)
  const { folder, inputDialog } = useFolders()
  const { showToast } = useToast()
  const [job, task] = useState(null)
  const [expanded, expand] = useState(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('nx.doc.folders') || '[]'))
    } catch {
      return new Set()
    }
  })
  const folders = options.folders
  const docs = documents.filter((d) => !d.trashedAt)
  function navigate(id) {
    closePicker()
    go(id)
  }
  function toggle(id) {
    const next = new Set(expanded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    expand(next)
    localStorage.setItem('nx.doc.folders', JSON.stringify([...next]))
  }
  async function importFolder(linked) {
    if (job) return
    closePicker()
    const progress = { cancel: false }
    task(progress)
    try {
      await store().hydrate()
      const result = await library('folder', { rootToken: linked?.rootToken })
      if (!result) return
      const tree = [...store().options.folders]
      const base = tree.length
      const make = (name, parent = '') => {
        const f = tree.find((t) => t.name === name && t.parent === parent)
        if (f) return f.id
        const id = crypto.randomUUID()
        tree.push({ id, name, parent })
        return id
      }
      const prior = tree.find((f) => f.rootToken === result.rootToken)
      const root = prior?.id || crypto.randomUUID()
      if (!prior)
        tree.push({ name: result.name || '本地目录', parent: '', id: root, rootToken: result.rootToken })

      let skipped = result.skipped,
        done = 0
      const paths = new Map(store().documents.map((d) => [d.filePath, d]))
      let changed = 0,
        added = 0
      for (const item of result.files) {
        if (progress.cancel) break
        task({ progress, label: ++done + ' / ' + result.files.length })
        if (paths.has(item.filePath)) {
          const existing = paths.get(item.filePath)
          if (existing.fileVersion !== item.version && !existing.trashedAt) changed++
          continue
        }
        try {
          const file = await library('open', item)
          let parent = root
          for (const name of item.relative.split(/[\\/]/).slice(0, -1)) parent = make(name, parent)
          await store().importFile({ ...file, folder: parent })
          paths.set(item.filePath, file)
          added++
        } catch {
          skipped++
        }
      }
      await setOption('folders', [...store().options.folders, ...tree.slice(base)])
      go(root)
      showToast(
        'info',
        (progress.cancel ? '导入已停止' : '扫描完成') +
          '，新增 ' +
          added +
          ' 项，跳过 ' +
          skipped +
          ' 项' +
          (changed ? '。' + changed + ' 个文件已在外部修改，请重新打开以载入' : '')
      )
    } catch (e) {
      showToast('error', e.message)
    } finally {
      task(null)
    }
  }
  useEffect(() => {
    function shortcut(e) {
      if (!(e.metaKey || e.ctrlKey) || hasOpenOverlay()) return
      const k = e.key.toLowerCase()
      if (e.defaultPrevented) return
      if (k === 'o') {
        e.preventDefault()
        e.stopImmediatePropagation()
        openFiles()
        return
      }
      if (e.shiftKey && k === 'n') {
        e.preventDefault()
        folder()
        return
      }
      if (e.shiftKey && k === 'f') {
        e.preventDefault()
        e.stopPropagation()
        go('all')
        requestAnimationFrame(() => document.querySelector('.lib-query')?.focus())
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  }, [])
  useEffect(() => {
    const scan = (e) => importFolder(e.detail)
    window.addEventListener('nx-scan-root', scan)
    return () => window.removeEventListener('nx-scan-root', scan)
  })
  const nav = (id, label, Icon, count) => (
    <button
      key={id}
      className={view === id && (active || activeId === 'nx-library') ? 'on' : ''}
      onClick={() => navigate(id)}
    >
      <Icon />
      {label}
      <small>{count || ''}</small>
    </button>
  )
  const tree = (parent = '', level = 0) =>
    folders
      .filter((f) => f.parent === parent)
      .map((f) => {
        const child = folders.some((c) => c.parent === f.id)
        const Chevron = expanded.has(f.id) ? CaretDown : CaretRight
        return (
          <div key={f.id}>
            <div
              className="ld-folder"
              style={{ paddingLeft: level * 13 }}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('nx-folder', f.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const source = e.dataTransfer.getData('nx-folder')
                if (source) {
                  let p = f
                  while (p) {
                    if (p.id === source) return
                    p = folders.find((x) => x.id === p.parent)
                  }
                  const moved = folders.find((x) => x.id === source)
                  if (moved)
                    setOption('folders', [
                      ...folders.filter((x) => x.id !== source),
                      { ...moved, parent: f.id }
                    ])
                } else patch(e.dataTransfer.getData('nx-docs').split(','), { folder: f.id })
              }}
            >
              {child ? (
                <button onClick={() => toggle(f.id)} aria-label="展开或收起">
                  <Chevron />
                </button>
              ) : (
                <i />
              )}
              <button
                className={view === f.id ? 'on' : ''}
                onClick={() => navigate(f.id)}
                onDoubleClick={() => folder(f.parent, f)}
              >
                {f.rootToken ? <FolderOpen weight="duotone" /> : <Folder weight="duotone" />}
                <span>{f.name}</span>
                <small>{docs.filter((d) => d.folder === f.id).length || ''}</small>
              </button>
            </div>
            {expanded.has(f.id) && tree(f.id, level + 1)}
          </div>
        )
      })
  if (search)
    return (
      <nav className="ld-nav">
        <button onClick={() => go('all', search)}>
          <Files />
          全文搜索 “{search}”
        </button>
      </nav>
    )
  return (
    <nav className="ld-nav">
      {picker && (
        <div className="ld-create">
          <button
            onClick={() => {
              closePicker()
              createDoc()
            }}
          >
            <FilePlus />
            新建 Markdown 文档
          </button>
          <button
            onClick={() => {
              closePicker()
              folder()
            }}
          >
            <Folder />
            新建文件夹
          </button>
          <button onClick={() => navigate('templates')}>
            <FileText />
            从模板新建
          </button>
          {['sql', 'json', 'txt'].map((ext) => {
            const Icon = ext === 'sql' ? FileSql : ext === 'json' ? BracketsCurly : NotePencil
            return (
              <button
                key={ext}
                onClick={() => {
                  closePicker()
                  createDoc(ext)
                }}
              >
                <Icon />
                新建 {ext.toUpperCase()}
              </button>
            )
          })}
          <button onClick={openFiles}>
            <FolderOpen />
            打开本地文件
          </button>
          {isTauri() && (
            <button onClick={() => importFolder()} disabled={!!job}>
              <Folder />
              关联本地目录
            </button>
          )}
        </div>
      )}
      {job && (
        <button
          onClick={() => {
            ;(job.progress || job).cancel = true
          }}
        >
          导入 {job.label || '准备中'} · 取消
        </button>
      )}
      {sections
        .slice(0, 5)
        .map(([id, title, Icon]) =>
          nav(
            id,
            title,
            Icon,
            id === 'all' ? docs.length : id === 'favorites' ? docs.filter((d) => d.favorite).length : null
          )
        )}
      <h4>
        文件夹
        <button aria-label="新建文件夹" onClick={() => folder()}>
          <Plus />
        </button>
      </h4>
      {tree()}
      {isTauri() && (
        <button onClick={() => importFolder()} disabled={!!job}>
          <FolderOpen />
          关联本地目录
        </button>
      )}
      {!folders.length && (
        <button onClick={() => folder()}>
          <Folder />
          创建第一个文件夹
        </button>
      )}
      {!!docs.some((d) => d.tags?.length) && <h4>标签</h4>}
      {[...new Set(docs.flatMap((d) => d.tags || []))].map((t) => nav('tag:' + t, t, Tag))}
      <hr />
      {sections
        .slice(5)
        .map(([id, title, Icon]) =>
          nav(id, title, Icon, id === 'trash' ? documents.length - docs.length : null)
        )}
      <h4>
        <PushPin />
        置顶与最近访问
      </h4>
      {inputDialog}
    </nav>
  )
}
