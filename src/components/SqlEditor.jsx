import { usePreference, shortcutLabel } from '../stores/usePreferences'
import { insertField } from '../utils/query-insertion'
import { useImperativeHandle, useEffect, useRef, useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import {
  Decoration,
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  highlightActiveLine,
  drawSelection,
  hoverTooltip,
  placeholder as cmPlaceholder,
  ViewPlugin
} from '@codemirror/view'
import { setDiagnostics } from '@codemirror/lint'
import { Compartment, EditorSelection, EditorState } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { sql, MySQL, MSSQL, PLSQL, PostgreSQL, SQLite, schemaCompletionSource } from '@codemirror/lang-sql'
import { autocompletion } from '@codemirror/autocomplete'
import {
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
  defaultHighlightStyle,
  bracketMatching,
  indentUnit
} from '@codemirror/language'
import { search, openSearchPanel } from '@codemirror/search'
import { getSqlStatementAtPosition } from './query/utils/sql-utils'
const settings = new Compartment()
// ── Theme (CSS variables integration) ──────────────────────
const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
    backgroundColor: 'var(--bg-base)',
    color: 'var(--text)'
  },
  '.cm-content': {
    padding: '12px 0',
    caretColor: 'var(--text)',
    lineHeight: '1.7'
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--text)'
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'rgba(99, 102, 241, .48) !important'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-base)',
    color: 'var(--text-subtle)',
    border: 'none',
    borderRight: '1px solid var(--border)'
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--bg-hover)',
    color: 'var(--text)'
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--bg-hover)'
  },
  '.cm-placeholder': {
    color: 'var(--text-subtle)',
    fontStyle: 'italic'
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace'
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    boxShadow: '0 8px 24px rgba(0, 0, 0, .18)',
    color: 'var(--text)',
    fontSize: '12px'
  },
  '.cm-tooltip-autocomplete ul li': {
    padding: '4px 8px'
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--primary-surface)',
    color: 'var(--primary)'
  }
})
/** 直接标记选中的文字，避免选区背景层被编辑器布局或主题背景遮挡。 */
const explicitSelectionHighlight = ViewPlugin.fromClass(
  class {
    decorations
    constructor(view) {
      this.decorations = this.buildDecorations(view)
    }
    update(update) {
      if (update.selectionSet || update.docChanged) {
        this.decorations = this.buildDecorations(update.view)
      }
    }
    buildDecorations(view) {
      const ranges = view.state.selection.ranges
        .filter((range) => !range.empty)
        .map((range) => Decoration.mark({ class: 'cm-explicit-selection' }).range(range.from, range.to))
      return Decoration.set(ranges, true)
    }
  },
  {
    decorations: (plugin) => plugin.decorations
  }
)
/** 搜索面板中文标签替换扩展 */
const searchPanelChinese = ViewPlugin.fromClass(
  class {
    observer
    constructor(_view) {
      this.observer = new MutationObserver(() => this.localize())
      this.observer.observe(document.body, { childList: true, subtree: true })
      requestAnimationFrame(() => this.localize())
    }
    localize() {
      const panel = document.querySelector('.cm-panel.cm-search')
      if (!panel || panel.dataset.localized) return
      panel.dataset.localized = '1'
      // 按钮文本：通过 name 属性定位
      const buttonText = {
        next: '下一个',
        prev: '上一个',
        select: '全选',
        replace: '替换',
        replaceAll: '全部替换'
      }
      panel.querySelectorAll('button[name]').forEach((btn) => {
        const name = btn.getAttribute('name') || ''
        if (buttonText[name]) btn.textContent = buttonText[name]
      })
      // 关闭按钮
      const closeBtn = panel.querySelector('button[name="close"]')
      if (closeBtn) closeBtn.setAttribute('aria-label', '关闭')
      // label 文本：通过文本内容匹配替换
      const labelMap = {
        'match case': '区分大小写',
        regexp: '正则表达式',
        'by word': '全字匹配'
      }
      panel.querySelectorAll('label').forEach((label) => {
        for (const [en, zh] of Object.entries(labelMap)) {
          if (label.textContent?.trim() === en) {
            const checkbox = label.querySelector('input')
            if (checkbox) {
              label.innerHTML = ''
              label.appendChild(checkbox)
              label.appendChild(document.createTextNode(` ${zh}`))
            }
          }
        }
      })
      // 输入框 placeholder
      const searchInput = panel.querySelector('input[name="search"]')
      if (searchInput) {
        searchInput.setAttribute('placeholder', '查找')
        searchInput.setAttribute('aria-label', '查找')
      }
      const replaceInput = panel.querySelector('input[name="replace"]')
      if (replaceInput) {
        replaceInput.setAttribute('placeholder', '替换')
        replaceInput.setAttribute('aria-label', '替换')
      }
    }
    destroy() {
      this.observer.disconnect()
    }
  }
)
// ── Component ──────────────────────────────────────────────
export default function SqlEditor({
  ref,
  value,
  onChange,
  onCursorChange,
  onSelectionChange,
  onCurrentStatementChange,
  onRunQuery,
  onFormatSql,
  onCompressSql,
  completionItems = [],
  tables,
  dialect = 'MySQL',
  placeholder
}) {
  const containerRef = useRef(null)
  const viewRef = useRef(null)
  const [contextMenu, setContextMenu] = useState(null)
  const onChangeRef = useRef(onChange)
  const onCursorChangeRef = useRef(onCursorChange)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const onCurrentStatementChangeRef = useRef(onCurrentStatementChange)
  const onRunQueryRef = useRef(onRunQuery)
  const onFormatSqlRef = useRef(onFormatSql)
  const onCompressSqlRef = useRef(onCompressSql)
  const completionItemsRef = useRef(completionItems)
  // Keep refs updated to avoid re-creating extensions
  onChangeRef.current = onChange
  onCursorChangeRef.current = onCursorChange
  onSelectionChangeRef.current = onSelectionChange
  onCurrentStatementChangeRef.current = onCurrentStatementChange
  onRunQueryRef.current = onRunQuery
  onFormatSqlRef.current = onFormatSql
  onCompressSqlRef.current = onCompressSql
  completionItemsRef.current = completionItems
  // Map dialect to CM6 SQL dialect
  const cmDialect =
    dialect === 'PostgreSQL'
      ? PostgreSQL
      : dialect === 'SQLite'
        ? SQLite
        : /SQL.?Server|MSSQL/i.test(dialect)
          ? MSSQL
          : dialect === 'Oracle'
            ? PLSQL
            : MySQL
  const lines = usePreference('sqlLines')
  const brackets = usePreference('sqlBrackets')
  const complete = usePreference('sqlComplete')
  const wrap = usePreference('sqlWrap')
  const size = usePreference('sqlSize')
  const font = usePreference('sqlFont')
  const indent = usePreference('sqlIndent')
  const runKey = usePreference('keyRun')
  const editorPreferences = useMemo(() => {
    const schema = Object.fromEntries(
      (tables || []).map((t) => [
        t.name,
        t.columns.map((c) => ({
          label: c.name,
          type: 'property',
          detail: c.type,
          info: t.name + '.' + c.name + (c.isPrimaryKey ? ' · 主键' : '')
        }))
      ])
    )
    const tableTip = hoverTooltip((view, pos) => {
      const word = view.state.wordAt(pos)
      if (!word) return null
      const name = view.state.sliceDoc(word.from, word.to)
      if (!Object.hasOwn(schema, name)) return null
      return {
        from: word.from,
        to: word.to,
        above: true,
        create() {
          const dom = document.createElement('pre')
          dom.className = 'nq-schema-tip'
          dom.textContent = [name, ...schema[name].map((c) => c.label + '   ' + c.detail)].join('\n')
          return { dom }
        }
      }
    })
    const completionExt = autocompletion({
      override: [
        schemaCompletionSource({ schema, dialect: cmDialect }),
        (context) => {
          // Local names are completion hints only. Do not use them to authorize editing.
          const prefix = context.matchBefore(/[\w\u4e00-\u9fff]+\.[\w\u4e00-\u9fff]*/)
          const word = context.matchBefore(/[\w\u4e00-\u9fff]+/)
          if (!prefix && !word) return null
          const doc = context.state.doc
          const text = doc.sliceString(
            Math.max(0, context.pos - 12000),
            context.pos + Math.min(12000, doc.length - context.pos)
          )
          const local = new Map()
          for (const m of text.matchAll(
            /(?:\bWITH(?:\s+RECURSIVE)?|,)\s+(\w+)\s*(?:\(([\w,\s]+)\))?\s+AS\s*\(\s*SELECT\s+([^;]*?)\s+FROM\b/gi
          ))
            local.set(m[1], m[2] || m[3])
          for (const m of text.matchAll(/\(\s*SELECT\s+([^;]*?)\s+FROM\s+[^();]+\)\s+(?:AS\s+)?(\w+)/gi))
            local.set(m[2], m[1])
          if (!local.size) return null
          if (!prefix)
            return {
              from: word.from,
              options: [...local.keys()].map((label) => ({ label, type: 'class', detail: '临时结果' }))
            }
          const [alias] = prefix.text.split('.')
          const projection = local.get(alias)
          if (!projection) return null
          const names = projection
            .split(',')
            .map((part) => part.trim().match(/(?:^|[.\s])([\w\u4e00-\u9fff]+)$/)?.[1])
            .filter(Boolean)
          return {
            from: prefix.from + alias.length + 1,
            options: names.map((label) => ({ label, type: 'property', detail: alias }))
          }
        },
        (context) => {
          const word = context.matchBefore(/[\w$\u4e00-\u9fff]+/)
          if (word && context.state.sliceDoc(Math.max(0, word.from - 1), word.from) === '.') return null
          if (!word || word.from === word.to) return null
          const options = completionItemsRef.current.map((item) => ({
            label: item,
            type: item === item.toUpperCase() ? 'keyword' : 'variable'
          }))
          return { from: word.from, options }
        }
      ]
    })
    const customKeymap = keymap.of([
      {
        key: runKey.replaceAll('+', '-'),
        run: (view) => {
          const { from, to } = view.state.selection.main
          const sqlToRun =
            from === to
              ? getSqlStatementAtPosition(view.state.doc.toString(), view.state.selection.main.head, dialect)
              : view.state.sliceDoc(from, to)
          onRunQueryRef.current?.(sqlToRun)
          return true
        }
      },
      {
        key: 'Mod-Shift-Enter',
        run: (view) => {
          onRunQueryRef.current?.(view.state.doc.toString(), 'all')
          return true
        }
      },
      {
        key: 'Alt-Shift-f',
        run: () => {
          onFormatSqlRef.current?.()
          return true
        }
      },
      {
        key: 'Alt-Shift-m',
        run: () => {
          onCompressSqlRef.current?.()
          return true
        }
      }
    ])
    return [
      lines ? [lineNumbers(), highlightActiveLineGutter(), foldGutter()] : [],
      tableTip,
      brackets ? bracketMatching() : [],
      complete ? completionExt : [],
      wrap ? EditorView.lineWrapping : [],
      EditorState.tabSize.of(indent),
      indentUnit.of(' '.repeat(indent)),
      customKeymap
    ]
  }, [lines, brackets, complete, wrap, indent, runKey, dialect, tables, cmDialect])
  const cursorKey = useRef('')
  const selectionKey = useRef('')
  useEffect(() => {
    if (!containerRef.current) return
    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        onChangeRef.current(update.state.doc.toString())
      }
      if (update.selectionSet || update.docChanged) {
        const pos = update.state.selection.main.head
        const line = update.state.doc.lineAt(pos)
        const nextCursor = line.number + ':' + (pos - line.from)
        if (nextCursor !== cursorKey.current) {
          cursorKey.current = nextCursor
          onCursorChangeRef.current?.({ line: line.number, column: pos - line.from + 1 })
        }
        const { from, to } = update.state.selection.main
        const nextSelection = from === to ? '' : update.state.sliceDoc(from, to)
        if (nextSelection !== selectionKey.current) {
          selectionKey.current = nextSelection
          onSelectionChangeRef.current?.(nextSelection)
        }
        // 仅当调用方需要当前语句时才解析全文，避免大脚本下每次按键全量扫描
        if (onCurrentStatementChangeRef.current) {
          onCurrentStatementChangeRef.current(getSqlStatementAtPosition(update.state.doc.toString(), pos, dialect))
        }
      }
    })
    const desktopContextMenu = EditorView.domEventHandlers({
      contextmenu: (event, view) => {
        event.preventDefault()
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
        const selection = view.state.selection.main
        if (position !== null && (position < selection.from || position > selection.to)) {
          view.dispatch({ selection: EditorSelection.cursor(position) })
        }
        view.focus()
        setContextMenu({
          x: Math.min(event.clientX, window.innerWidth - 184),
          y: Math.min(event.clientY, window.innerHeight - 252)
        })
        return true
      }
    })
    const extensions = [
      settings.of(editorPreferences),
      history(),
      EditorState.allowMultipleSelections.of(true),
      drawSelection(),
      highlightActiveLine(),
      sql({ dialect: cmDialect }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      editorTheme,
      syntaxHighlighting(defaultHighlightStyle),
      search({ top: true }),
      searchPanelChinese,
      updateListener,
      desktopContextMenu,
      explicitSelectionHighlight
    ]
    if (placeholder) {
      extensions.push(cmPlaceholder(placeholder))
    }
    const state = EditorState.create({
      doc: value,
      extensions
    })
    const view = new EditorView({
      state,
      parent: containerRef.current
    })
    viewRef.current = view
    onCurrentStatementChangeRef.current?.(getSqlStatementAtPosition(value, 0, dialect))
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmDialect])
  useEffect(() => {
    viewRef.current?.dispatch({ effects: settings.reconfigure(editorPreferences) })
  }, [editorPreferences])
  // Sync value from outside
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const currentValue = view.state.doc.toString()
    if (currentValue !== value) {
      view.dispatch({
        changes: { from: 0, to: currentValue.length, insert: value }
      })
    }
  }, [value])
  useImperativeHandle(
    ref,
    () => ({
      insertSql(text) {
        const v = viewRef.current
        if (!v) return
        const pos = v.state.doc.length
        const insert = (pos ? '\n\n' : '') + text
        v.dispatch({
          changes: { from: pos, insert },
          selection: { anchor: pos + insert.length },
          scrollIntoView: true
        })
        v.focus()
      },
      insertField: (clause, fragment) => insertField(viewRef.current, clause, fragment),
      focus: () => viewRef.current?.focus(),
      selection: () => viewRef.current?.state.selection.main,
      locate(from, to, message) {
        const v = viewRef.current
        if (!v || from < 0 || to > v.state.doc.length) return
        v.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
        if (message) v.dispatch(setDiagnostics(v.state, [{ from, to, message, severity: 'error' }]))
        v.focus()
      },
      clearErrors() {
        const v = viewRef.current
        if (v) v.dispatch(setDiagnostics(v.state, []))
      },
      openSearch: () => {
        if (viewRef.current) openSearchPanel(viewRef.current)
      }
    }),
    []
  )
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [contextMenu])
  const selectedText = () => {
    const view = viewRef.current
    if (!view) return ''
    const { from, to } = view.state.selection.main
    return from === to ? '' : view.state.sliceDoc(from, to)
  }
  const copySelection = async () => {
    const text = selectedText()
    if (text) await navigator.clipboard.writeText(text)
    setContextMenu(null)
  }
  const cutSelection = async () => {
    const view = viewRef.current
    const text = selectedText()
    if (!view || !text) return
    await navigator.clipboard.writeText(text)
    const { from, to } = view.state.selection.main
    view.dispatch({ changes: { from, to, insert: '' }, selection: EditorSelection.cursor(from) })
    view.focus()
    setContextMenu(null)
  }
  const pasteClipboard = async () => {
    const view = viewRef.current
    if (!view) return
    const text = await navigator.clipboard.readText()
    const { from, to } = view.state.selection.main
    view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length) })
    view.focus()
    setContextMenu(null)
  }
  const selectAll = () => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) })
    view.focus()
    setContextMenu(null)
  }
  const runFromContextMenu = (runAll) => {
    const view = viewRef.current
    if (!view) return
    const selection = selectedText()
    const sqlToRun = runAll
      ? view.state.doc.toString()
      : selection || getSqlStatementAtPosition(view.state.doc.toString(), view.state.selection.main.head, dialect)
    onRunQueryRef.current?.(sqlToRun, runAll ? 'all' : undefined)
    setContextMenu(null)
  }
  const hasSelection = Boolean(selectedText())
  return (
    <>
      <div
        ref={containerRef}
        className="sql-editor-cm6"
        style={{
          '--np-editor-font': font === 'mono' ? 'var(--font-mono)' : font + ', monospace',
          '--np-editor-size': size + 'px'
        }}
      />
      {contextMenu &&
        createPortal(
          <div
            className="sql-editor-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button type="button" disabled={!hasSelection} onClick={() => void cutSelection()}>
              剪切 <kbd>⌘X</kbd>
            </button>
            <button type="button" disabled={!hasSelection} onClick={() => void copySelection()}>
              复制 <kbd>⌘C</kbd>
            </button>
            <button type="button" onClick={() => void pasteClipboard()}>
              粘贴 <kbd>⌘V</kbd>
            </button>
            <button type="button" onClick={selectAll}>
              全选 <kbd>⌘A</kbd>
            </button>
            <span />
            <button type="button" onClick={() => runFromContextMenu(false)}>
              {hasSelection ? '运行选中 SQL' : '运行当前 SQL'} <kbd>{shortcutLabel(runKey)}</kbd>
            </button>
            <button type="button" onClick={() => runFromContextMenu(true)}>
              运行全部 SQL <kbd>⇧⌘↵</kbd>
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
