import { lazy, Suspense, useDeferredValue } from 'react'
import { diffLines } from 'diff'
import math from '@bytemd/plugin-math'
import mathZh from '@bytemd/plugin-math/locales/zh_Hans.json'
import mermaid from '@bytemd/plugin-mermaid'
import mermaidZh from '@bytemd/plugin-mermaid/locales/zh_Hans.json'
import 'katex/dist/katex.min.css'
import { library } from './document-storage'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
const RichMarkdown = lazy(() => import('./RichMarkdown'))
import { useCommands } from '../layout/commands'
import { getPreference, usePreference, shortcutValue, setPreference } from '../../stores/usePreferences'
import { backend } from '@/services/backend'
import { documentAccept } from '@/shared/document-files'
import { readBrowserDocument } from './document-import'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Editor } from '@bytemd/react'
import zhHans from 'bytemd/locales/zh_Hans.json'
import {
  ArrowsOut,
  ArrowsIn,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ClockCounterClockwise,
  Copy,
  DownloadSimple,
  FileMd,
  FloppyDisk,
  List,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  X
} from '@phosphor-icons/react'
import 'bytemd/dist/index.css'
import { useDocTabsStore } from '../../stores/tabs/useDocTabs'
import { useConfirmDialog } from '../ConfirmDialog'
import { useExportDialog } from '../ExportFileResult'
import {
  DOCUMENT_TEMPLATES,
  MARKDOWN_PLUGINS,
  documentStats,
  extractHeadings,
  findMarkdownMatches,
  renderDocumentHtml,
  sanitizeMarkdown
} from './markdown-utils'
import '../../styles/components/markdown.css'
const dateLabel = (timestamp) =>
  timestamp
    ? new Date(timestamp).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '刚刚'
function WorkbenchDialog({ title, children, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="md-dialog"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header>
        <strong>{title}</strong>
        <button type="button" aria-label="关闭" onClick={onClose}>
          <X />
        </button>
      </header>
      {children}
    </dialog>,
    document.body
  )
}
export default function MarkdownWorkspace({ tab, active }) {
  const draftStatus = useDocTabsStore((state) => state.draftStatus[tab.id])
  const storageError = useDocTabsStore((state) => state.storageError)
  const title = tab.title
  const [mode, setMode] = useState(() => getPreference('docMode'))
  const docFont = usePreference('docFont')
  const [sidebar, setSidebar] = useState(() => getPreference('docOutline'))
  const [panel, setPanel] = useState('outline')
  const [focusMode, setFocusMode] = useState(false)
  const fontSize = usePreference('docSize')
  const setFontSize = (value) => setPreference('docSize', value)
  const lineWrapping = usePreference('docWrap')
  const setLineWrapping = (value) => setPreference('docWrap', value)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const { showExportResult, exportDialog } = useExportDialog(active)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [revisionId, setRevisionId] = useState(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [cursor, setCursor] = useState({ line: 1, ch: 1, selected: 0 })
  const editor = useRef(null)
  const editorSession = useRef(null)
  const root = useRef(null)
  const fileInput = useRef(null)
  const searchInput = useRef(null)
  const busyRef = useRef(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const deferred = useDeferredValue(tab.content)
  const stats = useMemo(() => documentStats(deferred), [deferred])
  const [external, setExternal] = useState('')
  useEffect(() => {
    if (!active || !tab.fileVersion || !tab.filePath || !backend.markdown) return
    let live = true
    const check = () =>
      library('version', { fileToken: tab.fileToken, filePath: tab.filePath })
        .then((v) => {
          if (live) setExternal(v !== tab.fileVersion ? '外部文件已修改，请重新打开或另存为。' : '')
        })
        .catch(() => {
          if (live) setExternal('源文件不可访问，请重新打开授权或另存为。')
        })
    check()
    window.addEventListener('focus', check)
    return () => {
      live = false
      window.removeEventListener('focus', check)
    }
  }, [active, tab.fileVersion, tab.filePath])
  useEffect(() => {
    if (!tab.jump || !active) return
    setMode((m) => (m === 'edit' ? 'edit' : 'split'))
    const timer = setTimeout(() => {
      const pos = { line: tab.jump.line - 1, ch: 0 }
      editor.current?.setCursor(pos)
      editor.current?.scrollIntoView(pos, 80)
    }, 100)
    return () => clearTimeout(timer)
  }, [tab.jump, active])
  const headings = useMemo(() => extractHeadings(deferred), [deferred])
  const matches = useMemo(
    () => findMarkdownMatches(tab.content, query, caseSensitive),
    [tab.content, query, caseSensitive]
  )
  const revision = tab.revisions?.find((item) => item.id === revisionId)
  const dirty = tab.content !== tab.savedContent
  useEffect(() => {
    void useDocTabsStore.getState().hydrate()
  }, [])
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = window.setTimeout(() => setNotice(null), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (searchOpen) {
      if (mode === 'rich') setMode('edit')
      searchInput.current?.focus()
    }
  }, [searchOpen])
  const plugins = useMemo(
    () => [
      ...MARKDOWN_PLUGINS,
      math({ locale: mathZh, katexOptions: { trust: false } }),
      mermaid({ locale: mermaidZh, securityLevel: 'strict', startOnLoad: false }),
      {
        editorEffect: ({ editor: cm }) => {
          editor.current = cm
          const session = editorSession.current
          if (session && session.content === cm.getValue()) {
            cm.setHistory(session.history)
            cm.setSelections(session.selections)
            cm.scrollTo(session.scroll.left, session.scroll.top)
          }
          const track = () => {
            const position = cm.getCursor()
            setCursor({ line: position.line + 1, ch: position.ch + 1, selected: cm.getSelection().length })
          }
          cm.on('cursorActivity', track)
          track()
          return () => {
            editorSession.current = {
              content: cm.getValue(),
              history: cm.getHistory(),
              selections: cm.listSelections(),
              scroll: cm.getScrollInfo()
            }
            cm.off('cursorActivity', track)
            if (editor.current === cm) editor.current = null
          }
        },
        viewerEffect: ({ markdownBody }) => {
          let disposed = false
          markdownBody.querySelectorAll('pre > code').forEach((code) => {
            const pre = code.parentElement
            if (pre.previousElementSibling?.classList.contains('ld-code-buttons')) return
            const controls = document.createElement('div')
            controls.className = 'ld-code-buttons'
            const copy = document.createElement('button')
            copy.textContent = '复制代码'
            copy.onclick = async () => {
              try {
                await navigator.clipboard.writeText(code.textContent)
                copy.textContent = '已复制'
              } catch {
                copy.textContent = '复制失败'
              }
            }
            controls.append(copy)
            if (code.classList.contains('language-sql')) {
              const select = document.createElement('select')
              select.add(new Option('发送到查询编辑器…', ''))
              const connections = useConnectionStore
                .getState()
                .connections.filter((c) => !['SSH', 'RDP'].includes(c.engine))
              connections.forEach((c) => select.add(new Option(c.name, String(c.id))))
              select.onchange = () => {
                const c = connections.find((c) => String(c.id) === select.value)
                if (c)
                  useQueryTabsStore
                    .getState()
                    .openQueryWithSql(
                      c.id,
                      c.defaultDatabase || c.databases?.[0]?.name || '',
                      code.textContent,
                      connections
                    )
                select.value = ''
              }
              controls.append(select)
            }
            pre.before(controls)
          })
          markdownBody.querySelectorAll('a[href]').forEach((anchor) => {
            const a = anchor
            if (/^https?:/i.test(a.href)) {
              a.target = '_blank'
              a.rel = 'noopener noreferrer'
            }
          })
          if (tab.filePath && backend.markdown)
            markdownBody.querySelectorAll('img').forEach((img) => {
              const source = img.getAttribute('src') || ''
              if (source && !/^(?:[a-z]+:|\/\/|#)/i.test(source)) {
                void backend.markdown
                  .readImage(tab.filePath, source)
                  .then((url) => {
                    if (!disposed && url) img.src = url
                    else if (!disposed) img.alt = (img.alt || source) + '（请重新打开原文件以读取本地图片）'
                  })
                  .catch(() => {})
              }
            })
          return () => {
            disposed = true
          }
        }
      }
    ],
    [tab.filePath]
  )
  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      editor.current?.setOption('lineWrapping', lineWrapping)
      editor.current?.refresh()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, mode, fontSize, sidebar, focusMode, lineWrapping])
  const run = useCallback(async (label, action) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(label)
    setNotice(null)
    try {
      await action()
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : String(error), error: true })
    } finally {
      busyRef.current = false
      setBusy('')
    }
  }, [])
  const createDocument = useCallback((name = '未命名文档', content = '') => {
    useDocTabsStore.getState().openDocTab({ title: name, content, connectionName: '', databaseName: '' })
  }, [])
  const openFiles = useCallback(() => {
    if (!backend.documents && !backend.markdown) {
      fileInput.current?.click()
      return
    }
    void run('正在打开', async () => {
      await useDocTabsStore.getState().hydrate()
      const result = await (backend.documents || backend.markdown).open()
      if (!result.success) {
        if (!result.canceled) throw new Error(result.message || '打开失败')
        return
      }
      if ('errors' in result && Array.isArray(result.errors) && result.errors.length)
        setNotice({ text: result.errors.join('；'), error: true })
      const accepted = []
      for (const file of result.files) {
        const existing = await useDocTabsStore
          .getState()
          .full(useDocTabsStore.getState().documents.find((doc) => doc.filePath === file.filePath)?.id)
        if (
          existing &&
          existing.content !== existing.savedContent &&
          !(await confirm({
            title: '重新打开文档',
            message: '当前草稿有修改，是否载入磁盘上的内容？',
            detail: '当前内容会先保存为历史版本。',
            confirmLabel: '载入文件'
          }))
        )
          continue
        accepted.push(file)
      }
      // Keep this workspace active until every confirmation has been answered.
      for (const file of accepted) {
        useDocTabsStore.getState().openDocTab({ ...file, connectionName: '', databaseName: '' })
      }
    })
  }, [confirm, run])
  const importFiles = useCallback(
    async (files) => {
      await run('正在导入', async () => {
        await useDocTabsStore.getState().hydrate()
        const errors = []
        for (const file of files) {
          try {
            useDocTabsStore.getState().openDocTab(await readBrowserDocument(file))
          } catch (error) {
            errors.push(file.name + '：' + (error instanceof Error ? error.message : '打开失败'))
          }
        }
        if (errors.length) throw new Error(errors.join('；'))
      })
    },
    [run]
  )
  const save = useCallback(
    (saveAs = false, automatic = false) => {
      const content = tab.content
      const nextTitle = title.trim() || '未命名文档'
      useDocTabsStore.getState().renameDoc(tab.id, nextTitle)
      void run('正在保存', async () => {
        if (backend.markdown) {
          const result = await backend.markdown.save({
            title: nextTitle,
            content,
            filePath: tab.filePath,
            fileVersion: tab.fileVersion,
            automatic,
            saveAs
          })
          if (!result.success) {
            if (!result.canceled) throw new Error(result.message)
            return
          }
          if (result.filePath)
            useDocTabsStore.getState().markDocSaved(tab.id, content, result.filePath, result.fileVersion)
          setNotice({ text: '文档已保存到文件' })
        } else {
          const result = await backend.saveTextFile({
            defaultFileName: nextTitle + '.md',
            content,
            kind: 'markdown'
          })
          if (result.success && result.filePath) {
            useDocTabsStore.getState().markDocSaved(tab.id, content, result.filePath)
            setNotice({ text: '文档已保存到文件' })
          } else if (!result.canceled) throw new Error(result.message)
        }
      })
    },
    [run, tab, title]
  )
  const autoAttempt = useRef(null)
  const automatic = usePreference('autoSaveFiles')
  const interval = usePreference('autoSaveInterval')
  useEffect(() => {
    if (
      !automatic ||
      !backend.markdown ||
      busy ||
      !tab.filePath ||
      !tab.fileVersion ||
      tab.content === tab.savedContent
    )
      return
    const previous = autoAttempt.current
    if (previous?.id === tab.id && previous.version === tab.fileVersion && previous.content === tab.content)
      return
    const timer = setTimeout(() => {
      autoAttempt.current = { id: tab.id, version: tab.fileVersion, content: tab.content }
      save(false, true)
    }, interval * 1000)
    return () => clearTimeout(timer)
  }, [automatic, interval, busy, tab, save])
  const exportDocument = (kind) => {
    void run('正在导出', async () => {
      const result =
        kind === 'markdown'
          ? await backend.saveTextFile({
              defaultFileName: title + '.md',
              content: tab.content,
              kind: 'markdown'
            })
          : backend.markdown
            ? await backend.markdown.export({
                title,
                html: await renderDocumentHtml(title, tab.content, tab.filePath),
                kind
              })
            : { success: false, message: '此导出格式需要桌面版本' }
      if (result.success) showExportResult(result)
      else if (!('canceled' in result && result.canceled)) throw new Error(result.message)
    })
  }
  useCommands(active, {
    save: () => save(),
    saveAs: () => save(true),
    pdf: () => exportDocument('pdf'),
    preview: () => setMode(mode === 'preview' ? 'split' : 'preview')
  })
  const uploadImages = useCallback(
    async (files) => {
      try {
        const images = await Promise.all(
          files.map(async (file) => {
            if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(file.type))
              throw new Error('支持 PNG、JPG、GIF、WebP 和 SVG 图片')
            if (file.size > 5 * 1024 * 1024) throw new Error('单张图片不能超过 5 MB')
            const url = await new Promise((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result)
              reader.onerror = () => reject(new Error('图片读取失败'))
              reader.readAsDataURL(file)
            })
            if (getPreference('imageDir') && backend.markdown?.storeImage) {
              const stored = await backend.markdown.storeImage(url)
              if (!stored.success) throw Error(stored.message)
            }
            return { url, alt: file.name.replace(/[\[\]]/g, ''), title: file.name }
          })
        )
        if (images.reduce((sum, item) => sum + item.url.length, tab.content.length) > 20_000_000)
          throw new Error('图片会使文档超过 20 MB，请压缩图片后插入')
        return images
      } catch (error) {
        setNotice({ text: error instanceof Error ? error.message : String(error), error: true })
        return []
      }
    },
    [tab.content.length]
  )
  const find = useCallback(
    (direction) => {
      const cm = editor.current
      if (!cm || !matches.length) return
      const position = cm.indexFromPos(cm.getCursor(direction > 0 ? 'to' : 'from'))
      const match =
        direction > 0
          ? matches.find((item) => item.from >= position) || matches[0]
          : [...matches].reverse().find((item) => item.to <= position) || matches[matches.length - 1]
      cm.setSelection(cm.posFromIndex(match.from), cm.posFromIndex(match.to))
      cm.scrollIntoView({ from: cm.posFromIndex(match.from), to: cm.posFromIndex(match.to) }, 80)
      if (mode === 'preview') setMode('split')
    },
    [matches, mode]
  )
  const replace = (all) => {
    const cm = editor.current
    if (!cm || !matches.length) return
    useDocTabsStore.getState().checkpointDoc(tab.id, '替换前备份')
    if (all) {
      cm.operation(() => {
        for (const match of [...matches].reverse())
          cm.replaceRange(replacement, cm.posFromIndex(match.from), cm.posFromIndex(match.to), '+replace')
      })
      setNotice({ text: '已替换 ' + matches.length + ' 处' })
    } else {
      const selection = cm.getSelection()
      if (
        (caseSensitive ? selection : selection.toLowerCase()) ===
        (caseSensitive ? query : query.toLowerCase())
      )
        cm.replaceSelection(replacement, 'end', '+replace')
      else find(1)
    }
  }
  useEffect(() => {
    if (!active) return
    const keydown = (event) => {
      if (event.target?.closest('dialog, [role="dialog"], [role="alertdialog"]')) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (shortcutValue(event) === getPreference('keySave') || (mod && event.shiftKey && key === 's')) {
        event.preventDefault()
        event.stopPropagation()
        save(event.shiftKey && key === 's')
      } else if (mod && ['o', 'f', 'h'].includes(key)) {
        event.preventDefault()
        event.stopPropagation()
        if (key === 'o') openFiles()
        if (key === 'f' || key === 'h') {
          setSearchOpen(true)
          setReplaceOpen(key === 'h')
          searchInput.current?.focus()
        }
      } else if (mod && event.altKey && key === 'n') {
        event.preventDefault()
        event.stopPropagation()
        createDocument()
      } else if (event.key === 'Escape') {
        setSearchOpen(false)
        setFocusMode(false)
      }
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [active, save, openFiles, createDocument])
  if (!active) return null
  return (
    <div
      ref={root}
      className={'doc-workspace-container active md-workbench' + (focusMode ? ' md-focused' : '')}
      data-view={mode}
      style={{
        '--md-font-size': fontSize + 'px',
        '--np-doc-font':
          docFont === 'system' ? 'inherit' : docFont === 'mono' ? 'var(--font-mono)' : docFont + ', monospace'
      }}
      onDragOver={(event) => {
        if (
          [...event.dataTransfer.items].some(
            (item) => item.type === 'text/markdown' || item.type === 'text/plain'
          )
        )
          event.preventDefault()
      }}
      onDrop={(event) => {
        const files = [...event.dataTransfer.files].filter((file) =>
          /\.(md|markdown|mdown|txt)$/i.test(file.name)
        )
        if (files.length) {
          event.preventDefault()
          event.stopPropagation()
          void importFiles(files)
        }
      }}
    >
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={documentAccept}
        hidden
        onChange={(event) => {
          void importFiles([...(event.target.files || [])])
          event.target.value = ''
        }}
      />
      <div className="md-commandbar">
        <button
          className={sidebar ? 'selected' : ''}
          aria-label="切换目录与版本侧栏"
          title="目录与历史版本"
          onClick={() => setSidebar(!sidebar)}
        >
          <SidebarSimple />
        </button>
        <button onClick={() => setTemplatesOpen(true)}>
          <BookOpen />
          模板
        </button>
        <button className={searchOpen ? 'selected' : ''} onClick={() => setSearchOpen(!searchOpen)}>
          <MagnifyingGlass />
          查找替换
        </button>
        <button
          className="md-primary"
          onClick={() => save()}
          disabled={!!busy}
          title="保存到文件（Ctrl/⌘+S）"
        >
          <FloppyDisk />
          保存{dirty && <span className="md-unsaved-dot" />}
        </button>
        <details className="md-menu">
          <summary>
            <DownloadSimple />
            导出
          </summary>
          <div>
            <button
              onClick={(event) => {
                event.currentTarget.closest('details')?.removeAttribute('open')
                save(true)
              }}
              disabled={!!busy}
            >
              另存为… <kbd>⇧⌘S</kbd>
            </button>
            {['markdown', 'html', 'pdf', 'doc'].map((kind) => (
              <button
                key={kind}
                disabled={!!busy}
                onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open')
                  exportDocument(kind)
                }}
              >
                {
                  {
                    markdown: 'Markdown (.md)',
                    html: '网页 (.html)',
                    pdf: 'PDF (.pdf)',
                    doc: 'Word 兼容文档 (.doc)'
                  }[kind]
                }
              </button>
            ))}
          </div>
        </details>
        <button
          onClick={() =>
            void run('正在复制', async () => {
              await navigator.clipboard.writeText(tab.content)
              setNotice({ text: '已复制 Markdown 源文' })
            })
          }
        >
          <Copy />
          复制
        </button>
        <div className="md-view-switch" aria-label="显示模式">
          {['rich', 'edit', 'split', 'preview'].map((view) => (
            <button
              aria-pressed={mode === view}
              className={mode === view ? 'selected' : ''}
              key={view}
              onClick={() => setMode(view)}
            >
              {{ rich: '所见即所得', edit: '源码', split: '分栏', preview: '阅读' }[view]}
            </button>
          ))}
        </div>
        <label className="md-font-control" title="编辑字号">
          <span>Aa</span>
          <select
            aria-label="编辑字号"
            value={fontSize}
            onChange={(event) => setFontSize(Number(event.target.value))}
          >
            {Array.from({ length: 19 }, (_, index) => 10 + index).map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button
          title="自动换行"
          aria-pressed={lineWrapping}
          className={lineWrapping ? 'selected' : ''}
          onClick={() => setLineWrapping(!lineWrapping)}
        >
          换行
        </button>
        <button
          title={focusMode ? '退出专注（Esc）' : '专注写作'}
          aria-label="专注写作"
          onClick={() => setFocusMode(!focusMode)}
        >
          {focusMode ? <ArrowsIn /> : <ArrowsOut />}
        </button>
        <button onClick={() => setHelpOpen(true)}>帮助</button>
      </div>
      {storageError && (
        <div className="md-notice error" role="alert">
          {storageError}
          <button onClick={() => save(true)}>另存为</button>
        </div>
      )}
      {notice && (
        <div
          className={'md-notice' + (notice.error ? ' error' : '')}
          role={notice.error ? 'alert' : 'status'}
        >
          <span>{notice.text}</span>
          <button aria-label="关闭提示" onClick={() => setNotice(null)}>
            <X />
          </button>
        </div>
      )}
      {exportDialog}
      <div className="md-layout">
        {sidebar && !focusMode && (
          <aside className="md-sidebar">
            <nav aria-label="目录与历史版本">
              <button
                aria-pressed={panel === 'outline'}
                className={panel === 'outline' ? 'selected' : ''}
                onClick={() => setPanel('outline')}
              >
                <List />
                目录
              </button>
              <button
                aria-pressed={panel === 'history'}
                className={panel === 'history' ? 'selected' : ''}
                onClick={() => setPanel('history')}
              >
                <ClockCounterClockwise />
                版本
              </button>
            </nav>
            {panel === 'outline' && (
              <>
                <div className="md-sidebar-label">
                  文档大纲 <span>{headings.length}</span>
                </div>
                <div className="md-sidebar-list md-outline">
                  {headings.map((heading, index) => (
                    <button
                      key={heading.line}
                      title={heading.text}
                      style={{ paddingLeft: 14 + (heading.level - 1) * 12 }}
                      onClick={() => {
                        if (mode === 'rich') {
                          root.current
                            ?.querySelectorAll('.toastui-editor-ww-container :is(h1,h2,h3,h4,h5,h6)')
                            [index]?.scrollIntoView({ block: 'start' })
                          return
                        }
                        editor.current?.setCursor({ line: heading.line, ch: 0 })
                        editor.current?.scrollIntoView({ line: heading.line, ch: 0 }, 50)
                        root.current
                          ?.querySelectorAll(
                            '.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6'
                          )
                          [index]?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                      }}
                    >
                      <span className="md-heading-level">H{heading.level}</span>
                      {heading.text || '未命名标题'}
                    </button>
                  ))}
                  {!headings.length && (
                    <div className="md-empty-note">
                      <List size={26} />
                      <p>从一个标题开始</p>
                      <small>
                        输入 #、## 或 ###
                        <br />
                        自动生成文档目录
                      </small>
                    </div>
                  )}
                </div>
                <div className="md-sidebar-hint">点击标题，快速定位正文</div>
              </>
            )}
            {panel === 'history' && (
              <>
                <div className="md-sidebar-label">
                  最近版本{' '}
                  <span>
                    {tab.revisions?.length || 0}/{getPreference('docVersions')}
                  </span>
                </div>
                <button
                  className="md-snapshot-button"
                  onClick={() => {
                    useDocTabsStore.getState().checkpointDoc(tab.id)
                    setNotice({ text: '当前版本已记录；相同内容不会重复记录' })
                  }}
                >
                  <Plus />
                  记录当前版本
                </button>
                <div className="md-sidebar-list">
                  {tab.revisions?.map((item) => (
                    <button className="md-revision-item" key={item.id} onClick={() => setRevisionId(item.id)}>
                      <ClockCounterClockwise />
                      <span>
                        <strong>{item.label}</strong>
                        <small>
                          {dateLabel(item.createdAt)} · {item.content.length} 字符
                        </small>
                      </span>
                    </button>
                  ))}
                  {!tab.revisions?.length && <p className="md-empty-note">编辑和保存时会记录版本。</p>}
                </div>
                <div className="md-sidebar-hint">最多保留 12 个版本，大文档按容量保留。恢复前自动备份。</div>
              </>
            )}
          </aside>
        )}
        <main className="md-editor-area">
          {searchOpen && (
            <div className="md-search-panel">
              <div>
                <MagnifyingGlass />
                <input
                  ref={searchInput}
                  aria-label="查找内容"
                  placeholder="查找内容"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      find(event.shiftKey ? -1 : 1)
                    }
                  }}
                />
                <span>{matches.length} 处</span>
                <button
                  aria-label="区分大小写"
                  aria-pressed={caseSensitive}
                  className={caseSensitive ? 'selected' : ''}
                  onClick={() => setCaseSensitive(!caseSensitive)}
                >
                  Aa
                </button>
                <button aria-label="上一个匹配" disabled={!matches.length} onClick={() => find(-1)}>
                  <ArrowUp />
                </button>
                <button aria-label="下一个匹配" disabled={!matches.length} onClick={() => find(1)}>
                  <ArrowDown />
                </button>
                <button onClick={() => setReplaceOpen(!replaceOpen)}>替换</button>
                <button aria-label="关闭查找" onClick={() => setSearchOpen(false)}>
                  <X />
                </button>
              </div>
              {replaceOpen && (
                <div>
                  <input
                    aria-label="替换为"
                    placeholder="替换为"
                    value={replacement}
                    onChange={(event) => setReplacement(event.target.value)}
                  />
                  <button disabled={!matches.length} onClick={() => replace(false)}>
                    替换当前
                  </button>
                  <button disabled={!matches.length} onClick={() => replace(true)}>
                    全部替换
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="md-pane-labels">
            {mode !== 'preview' && (
              <span>
                MARKDOWN <small>源文</small>
              </span>
            )}
            {mode !== 'edit' && (
              <span>
                PREVIEW <small>实时预览</small>
              </span>
            )}
          </div>
          {external && <p role="alert">{external}</p>}
          {mode === 'rich' ? (
            <Suspense fallback="正在加载编辑器…">
              <RichMarkdown tab={tab} />
            </Suspense>
          ) : (
            <div className="doc-bytemd-wrapper">
              <Editor
                value={tab.content}
                plugins={plugins}
                mode="split"
                locale={zhHans}
                sanitize={sanitizeMarkdown}
                previewDebounce={160}
                placeholder={
                  '# 从这里开始写作\n\n记录想法、编写文档，或从上方模板开始。\n\n支持拖入 Markdown 文件、粘贴或拖入图片。'
                }
                editorConfig={{ lineNumbers: true, lineWrapping, tabSize: 2 }}
                uploadImages={uploadImages}
                onChange={(content) => useDocTabsStore.getState().updateDocContent(tab.id, content)}
              />
            </div>
          )}
        </main>
      </div>
      <footer className="md-statusbar">
        <span className={draftStatus === 'error' ? 'md-status-error' : ''}>
          <Check />
          {busy ||
            (draftStatus === 'saving'
              ? '正在保存草稿…'
              : draftStatus === 'error'
                ? '草稿未保存'
                : tab.filePath && !dirty
                  ? '已保存到磁盘'
                  : '本地草稿已保存')}
        </span>
        <span>{tab.filePath ? (dirty ? '文件有未保存修改' : '文件已同步') : '尚未保存到文件'}</span>
        <div />
        <span>
          {cursor.selected ? '已选 ' + cursor.selected + ' 字符' : '行 ' + cursor.line + '，列 ' + cursor.ch}
        </span>
        <span>
          {stats.words} 字 · {stats.lines} 行
        </span>
        <span>阅读约 {stats.minutes} 分钟</span>
        <span>UTF-8</span>
      </footer>
      {templatesOpen && (
        <WorkbenchDialog title="从模板新建" onClose={() => setTemplatesOpen(false)}>
          <p className="md-dialog-description">选择文档结构，在新文档中开始写作。</p>
          <div className="md-template-grid">
            {DOCUMENT_TEMPLATES.map((template) => (
              <button
                key={template.name}
                onClick={() => {
                  setTemplatesOpen(false)
                  createDocument(template.name, template.content)
                }}
              >
                <FileMd />
                <strong>{template.name}</strong>
                <small>{template.description}</small>
                <span>使用模板 →</span>
              </button>
            ))}
          </div>
        </WorkbenchDialog>
      )}
      {revision && (
        <WorkbenchDialog
          title={'历史版本 · ' + dateLabel(revision.createdAt)}
          onClose={() => setRevisionId(null)}
        >
          <p>与当前版本对比　红色为已删除，绿色为新增</p>
          <pre className="md-revision-preview ld-diff">
            {(revision.content.length + tab.content.length < 180000
              ? diffLines(revision.content, tab.content, { maxEditLength: 1500 })
              : null
            )?.map((part, i) => (
              <span key={i} className={part.added ? 'added' : part.removed ? 'removed' : ''}>
                {part.value}
              </span>
            )) || '差异过大，显示历史原文。\n' + revision.content}
          </pre>
          <footer>
            <button onClick={() => setRevisionId(null)}>取消</button>
            <button
              className="md-primary"
              onClick={() => {
                useDocTabsStore.getState().restoreRevision(tab.id, revision.id)
                setRevisionId(null)
                setNotice({ text: '已恢复历史版本，恢复前的内容已备份' })
              }}
            >
              恢复此版本
            </button>
          </footer>
        </WorkbenchDialog>
      )}
      {helpOpen && (
        <WorkbenchDialog title="Markdown 使用指南" onClose={() => setHelpOpen(false)}>
          <div className="md-help">
            <p>
              草稿自动保存在当前电脑，关闭标签页后可从左侧主导航的“文档列表”找回。保存按钮将内容写入 .md
              文件。
            </p>
            <dl>
              <dt>Ctrl / ⌘ + S</dt>
              <dd>保存到文件</dd>
              <dt>Ctrl / ⌘ + Shift + S</dt>
              <dd>另存为</dd>
              <dt>Ctrl / ⌘ + O</dt>
              <dd>打开本地文档</dd>
              <dt>Ctrl / ⌘ + F / H</dt>
              <dd>查找 / 替换</dd>
              <dt>Ctrl / ⌘ + B / I</dt>
              <dd>粗体 / 斜体</dd>
              <dt>Ctrl / ⌘ + Z</dt>
              <dd>撤销编辑</dd>
            </dl>
            <p>
              支持表格、任务清单、删除线、代码高亮与同步滚动。通过图片按钮、粘贴或拖放插入图片；嵌入图片随文档一起保存。
            </p>
            <p>
              本地引用图片可从打开文档所在目录及子目录读取。Word 导出为兼容 HTML 的 .doc；PDF 使用 A4
              排版，支持文字选择与搜索。
            </p>
          </div>
        </WorkbenchDialog>
      )}
      {confirmDialog}
    </div>
  )
}
