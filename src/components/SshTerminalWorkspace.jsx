import RemoteEditor from './ssh/RemoteEditor'
import { Queue, QueueToggle, useTransfers } from './ssh/Transfers'
import Board, { Clock, Compose } from './ssh/Board'
import { History, record, download } from './ssh/History'
import {
  identity,
  envLabel,
  statusLabel,
  themes,
  loadLocal,
  saveLocal,
  pendingAfter,
  cleanPaste,
  shellQuote
} from './ssh/model'
import { Columns, DotsThree, ChartLine, X, ArrowsIn } from '@phosphor-icons/react'
import { useCommands } from './layout/commands'
import { getPreference, usePreference, setPreference } from '../stores/usePreferences'
import { backend } from '@/services/backend'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { WebglAddon } from '@xterm/addon-webgl'
import {
  ArrowsOut,
  Broom,
  ClipboardText,
  Copy,
  FolderOpen,
  Lightning,
  MagnifyingGlass,
  Plus,
  SelectionAll
} from '@phosphor-icons/react'
import '@xterm/xterm/css/xterm.css'
import { LS_KEYS } from '../utils/localStorage-keys'
import { useConnectionStore } from '../stores/useConnectionStore'
import { useTerminalTabsStore } from '../stores/tabs/useTerminalTabs'
import { useInputDialog } from './InputDialog'
import SshDownloadDialog from './SshDownloadDialog'
import SshSnippetsDrawer from './SshSnippetsDrawer'
import SshFilePanel from './SshFilePanel'
import SshServerInfoPanel from './SshServerInfoPanel'
// ---------------------------------------------------------------------------
// xterm.js dark theme (canvas stays dark for terminal readability)
// ---------------------------------------------------------------------------
const xtermTheme = {
  background: '#131829',
  foreground: '#d8e1f5',
  cursor: '#2ee8f5',
  cursorAccent: '#131829',
  selectionBackground: '#33467c',
  selectionForeground: '#ffffff',
  black: '#131829',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e2e8f0',
  brightBlack: '#64748b',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#f8fafc'
}
const FILE_PANEL_WIDTH_KEY = LS_KEYS.SSH_FILE_PANEL_WIDTH
const SERVER_INFO_WIDTH_KEY = LS_KEYS.SSH_SERVER_INFO_WIDTH
export default function SshTerminalWorkspace(props) {
  return <Board Pane={Pane} {...props} />
}
function Pane({ connection, sessionId, active, request, desk }) {
  const [start, started] = useState(0)
  const [phase, stage] = useState('')
  const [compose, preview] = useState(null)
  const [menu, more] = useState(false)
  const [history, replay] = useState(false)
  const [recording, toggle] = useState(false)
  const log = useRef({ enabled: false, frames: [], bytes: 0 })
  const visible = useRef(active)
  visible.current = active
  const [cwd, setCwd] = useState('')
  const [follow, track] = useState(false)
  const [editor, openEditor] = useState(null)
  const [dirty, dirtyChanged] = useState(false)
  useEffect(() => {
    function mark(value) {
      useTerminalTabsStore.setState((state) => ({
        sshTerminalTabs: state.sshTerminalTabs.map((t) => {
          if (t.id !== desk.root) return t
          const ids = new Set(t.edits)
          if (value) ids.add(sessionId)
          else ids.delete(sessionId)
          return { ...t, edits: [...ids] }
        })
      }))
    }
    if (dirty) {
      mark(true)
      return () => mark(false)
    }
  }, [dirty, desk.root, sessionId])
  const [notice, warn] = useState('')
  const [retrying, retry] = useState(false)
  function unread(value) {
    const store = useTerminalTabsStore.getState()
    if (!!store.sshTerminalTabs.find((t) => t.id === desk.root)?.unread !== value)
      useTerminalTabsStore.setState({
        sshTerminalTabs: store.sshTerminalTabs.map((t) => (t.id === desk.root ? { ...t, unread: value } : t))
      })
  }
  useEffect(() => {
    if (active) unread(false)
    else {
      more(false)
      preview(null)
      setContextMenu(null)
      setFileContextMenu(null)
    }
  }, [active])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => warn(''), 3200)
    return () => clearTimeout(id)
  }, [notice])
  const createSshTerminal = useTerminalTabsStore((state) => state.createSshTerminal)
  const { showInputDialog, inputDialog } = useInputDialog()
  // ---- state ---------------------------------------------------------------
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState(null)
  const [connectLatency, setConnectLatency] = useState(null)
  const sessionStatus = connecting ? 'connecting' : connected ? 'online' : connectError ? 'failed' : 'offline'
  useEffect(() => {
    if (!desk.idx) useTerminalTabsStore.getState().setSessionStatus(sessionId, sessionStatus)
  }, [sessionId, sessionStatus])
  const fontSize = usePreference('terminalSize')
  const terminalFont = usePreference('terminalFont')
  const terminalTheme = usePreference('terminalTheme')
  const cursorStyle = usePreference('cursor')
  const cursorBlink = usePreference('blink')
  const scrollback = usePreference('scrollback')
  const showHidden = usePreference('hiddenFiles')
  const setFontSize = (next) =>
    setPreference('terminalSize', typeof next === 'function' ? next(getPreference('terminalSize')) : next)
  const [background, foreground, cursor, selectionBackground] = themes[terminalTheme] || []
  const [colors, custom] = useState(() => loadLocal('colors', {}))
  const theme = {
    ...(background ? { background, foreground, cursor, selectionBackground } : xtermTheme),
    ...colors[terminalTheme]
  }
  function palette(newColors) {
    const value = { ...colors, [terminalTheme]: newColors }
    saveLocal('colors', value)
    custom(value)
  }
  const fontFamily =
    terminalFont === 'mono'
      ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
      : terminalFont + ', monospace'
  const [cols, setCols] = useState(80)
  const [rows, setRows] = useState(24)
  const [contextMenu, setContextMenu] = useState(null)
  const [panel, setPanel] = useState(getPreference('serverInfo') ? 'info' : '')
  const filePanelOpen = panel === 'files',
    showServerInfo = panel === 'info',
    showSnippets = panel === 'commands'
  useEffect(() => {
    if (desk.focus) setPanel('')
  }, [desk.focus])
  const changePanel = (name) => {
    setPanel((v) => (v === name ? '' : name))
    setFileContextMenu(null)
    more(false)
  }

  const [remotePath, setRemotePath] = useState('.')
  const [pathInput, setPathInput] = useState('.')
  const [remoteFiles, setRemoteFiles] = useState([])
  const [selectedFile, setSelectedFile] = useState(null)
  const [fileBusy, setFileBusy] = useState(false)

  const [downloadProgress, setDownloadProgress] = useState(null)
  const [downloadDialog, setDownloadDialog] = useState(null)
  const [downloadError, setDownloadError] = useState(null)
  const [cancelingTransfer, setCancelingTransfer] = useState(null)
  const [fileMessage, setFileMessage] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [fileContextMenu, setFileContextMenu] = useState(null)
  const [filePanelWidth, setFilePanelWidth] = useState(() => {
    const stored = Number(localStorage.getItem(FILE_PANEL_WIDTH_KEY))
    return Number.isFinite(stored) && stored >= 260 ? stored : 340
  })
  useEffect(() => {
    if (request) setPanel(request.command)
  }, [request])
  const [serverInfoWidth, setServerInfoWidth] = useState(() => {
    const stored = Number(localStorage.getItem(SERVER_INFO_WIDTH_KEY))
    return Number.isFinite(stored) && stored >= 280 ? stored : 340
  })
  const [fileFilter, setFileFilter] = useState('')
  const [isDraggingOver, setIsDraggingOver] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const copyRemotePath = useCallback((path) => {
    navigator.clipboard.writeText(path).catch(() => {})
    setFileContextMenu(null)
    setFileMessage({ type: 'success', text: '已复制远程文件路径' })
  }, [])
  const copyFileName = useCallback((name) => {
    navigator.clipboard.writeText(name).catch(() => {})
    setFileContextMenu(null)
    setFileMessage({ type: 'success', text: '已复制文件名' })
  }, [])
  const selectAllTerminal = useCallback(() => {
    terminalRef.current?.selectAll()
    setContextMenu(null)
  }, [])
  const filteredRemoteFiles = useMemo(() => {
    const kw = fileFilter.trim().toLowerCase()
    return remoteFiles.filter(
      (file) => (showHidden || !file.name.startsWith('.')) && file.name.toLowerCase().includes(kw)
    )
  }, [remoteFiles, fileFilter, showHidden])
  // ---- refs ----------------------------------------------------------------
  const terminalBodyRef = useRef(null)
  const containerRef = useRef(null)
  const terminalRef = useRef(null)
  const fitAddonRef = useRef(null)
  const isDisconnectingRef = useRef(false)
  const outputSubscriptionRef = useRef(null)
  const closedSubscriptionRef = useRef(null)
  const connectGenerationRef = useRef(0)
  const fontSizeRef = useRef(fontSize)
  const filePanelWidthRef = useRef(filePanelWidth)
  const serverInfoWidthRef = useRef(serverInfoWidth)
  const searchAddonRef = useRef(null)
  fontSizeRef.current = fontSize
  filePanelWidthRef.current = filePanelWidth
  serverInfoWidthRef.current = serverInfoWidth

  useEffect(() => backend.ssh.onDownloadProgress(sessionId, setDownloadProgress), [sessionId])
  const ssh = () => backend.ssh
  const loadRemoteDirectory = useCallback(
    async (path) => {
      if (!connected) return
      setFileBusy(true)
      setFileMessage(null)
      const result = await ssh().listFiles(sessionId, path)
      setFileBusy(false)
      if (!result.success) {
        setFileMessage({ type: 'error', text: result.message })
        return
      }
      setRemotePath(result.path)
      setPathInput(result.path)
      setDeleteTarget(null)
      setRemoteFiles(result.entries)
      setSelectedFile(null)
    },
    [connected, sessionId]
  )
  const showFileResult = useCallback((success, message, canceled) => {
    if (canceled) return
    setFileMessage({ type: success ? 'success' : 'error', text: message })
  }, [])
  const queue = useTransfers({ sessionId, connected, remotePath, refresh: loadRemoteDirectory })
  function revealRemoteDirectory(dir) {
    track(false)
    setFileFilter('')
    if (filePanelOpen) void loadRemoteDirectory(dir)
    else {
      setRemotePath(dir)
      setPathInput(dir)
      setRemoteFiles([])
      setSelectedFile(null)
      setPanel('files')
    }
  }
  const uploadRemoteFiles = (folder = false) =>
    queue.push([{ dir: remotePath, name: folder ? '上传文件夹' : '选择上传文件', folder }])
  function pathsUpload(paths) {
    if (paths.length)
      queue.push(paths.map((local) => ({ dir: remotePath, local, name: local.split('/').pop() })))
  }
  async function fileCommand(op, entry) {
    setFileContextMenu(null)
    const path = entry?.path || remotePath
    if (/[\x00-\x1f]/.test(path)) {
      warn('路径包含控制字符，无法生成命令')
      return
    }
    if (op === 'cd') {
      preview('cd ' + shellQuote(path))
      return
    }
    if (op === 'archive' || op === 'extract') {
      const source = shellQuote(path)
      const dest = shellQuote(path + (op === 'archive' ? '.tar.gz' : '.unpacked'))
      preview(
        op === 'archive'
          ? '(set -C; tar -czf - -C ' +
              shellQuote(remotePath) +
              ' -- ' +
              shellQuote(entry.name) +
              ' > ' +
              dest +
              ')'
          : 'python3 -c ' +
              shellQuote(
                "import tarfile,sys,os; os.mkdir(sys.argv[2]); tarfile.open(sys.argv[1]).extractall(sys.argv[2],filter='data')"
              ) +
              ' ' +
              source +
              ' ' +
              dest
      )
      return
    }
    const input = await showInputDialog({
      title: { mkdir: '新建文件夹', create: '新建文件', chmod: '修改权限' }[op],
      message: path,
      defaultValue: entry?.mode || '',
      placeholder: op === 'chmod' ? '三位八进制，如 644' : '请输入名称'
    })
    if (!input || !sshConnectedRef.current) return
    setFileBusy(true)
    const res = await backend.ssh.fileAction(sessionId, { op, path, name: input, mode: input })
    if (res.success) await loadRemoteDirectory(remotePath)
    else showFileResult(false, res.message)
    setFileBusy(false)
  }
  const handleDragOver = useCallback((e) => {
    e.preventDefault()
    setIsDraggingOver(true)
  }, [])
  const handleDragLeave = useCallback((e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (
      e.clientX < rect.left ||
      e.clientX >= rect.right ||
      e.clientY < rect.top ||
      e.clientY >= rect.bottom
    ) {
      setIsDraggingOver(false)
    }
  }, [])
  function handleFileDrop(e) {
    e.preventDefault()
    setIsDraggingOver(false)
    if (!connected || fileBusy) return
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => f.path)
      .filter(Boolean)
    if (paths.length) pathsUpload(paths)
    else uploadRemoteFiles()
  }
  const downloadRemoteFile = useCallback(
    async (entry, defaultLocation = false) => {
      const target = entry ?? selectedFile
      if (!target || !connected || fileBusy) return
      setFileBusy(true)
      setFileContextMenu(null)
      setDownloadProgress(null)
      setDownloadError(null)
      setCancelingTransfer(null)
      const download = { name: target.name, directory: target.type === 'directory' }
      setDownloadDialog(download)
      try {
        const result = await (defaultLocation
          ? ssh().openFile(sessionId, target)
          : ssh().downloadFile(sessionId, target))
        setDownloadError(null)
        setDownloadDialog({ ...download, result })
      } catch (error) {
        setDownloadDialog({
          ...download,
          result: {
            success: false,
            message: `下载失败：${error instanceof Error ? error.message : String(error)}`
          }
        })
      } finally {
        setFileBusy(false)
        setCancelingTransfer(null)
      }
    },
    [connected, fileBusy, selectedFile, sessionId]
  )
  const openRemoteEntry = useCallback(
    async (entry) => {
      setFileContextMenu(null)
      setSelectedFile(entry)
      if (entry.type === 'directory') {
        await loadRemoteDirectory(entry.path)
        return
      }
      if (/\.(png|jpe?g|webp|gif|pdf)$/i.test(entry.name)) await downloadRemoteFile(entry, true)
      else openEditor(entry)
    },
    [downloadRemoteFile, loadRemoteDirectory]
  )
  const cancelFileTransfer = useCallback(
    async (direction) => {
      if (cancelingTransfer) return
      setCancelingTransfer(direction)
      try {
        const result = await ssh().cancelFileTransfer(sessionId, direction)
        if (!result.success) throw new Error(result.message)
      } catch (error) {
        setCancelingTransfer(null)
        const message = error instanceof Error ? error.message : String(error)
        if (direction === 'download') setDownloadError(message)
        else setFileMessage({ type: 'error', text: message })
      }
    },
    [cancelingTransfer, sessionId]
  )
  const beginFilePanelResize = useCallback((event) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = filePanelWidthRef.current
    const bodyWidth = terminalBodyRef.current?.getBoundingClientRect().width ?? window.innerWidth
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const move = (moveEvent) => {
      const maximum = Math.max(260, bodyWidth - 320 - 5)
      setFilePanelWidth(Math.max(260, Math.min(maximum, startWidth + startX - moveEvent.clientX)))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      localStorage.setItem(FILE_PANEL_WIDTH_KEY, String(Math.round(filePanelWidthRef.current)))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }, [])
  const beginServerInfoResize = useCallback((event) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = serverInfoWidthRef.current
    const bodyWidth = terminalBodyRef.current?.getBoundingClientRect().width ?? window.innerWidth
    const previousCursor = document.body.style.cursor
    const previousUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const move = (moveEvent) => {
      const maximum = Math.max(280, bodyWidth - 320 - 5)
      setServerInfoWidth(Math.max(280, Math.min(maximum, startWidth + startX - moveEvent.clientX)))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousUserSelect
      localStorage.setItem(SERVER_INFO_WIDTH_KEY, String(Math.round(serverInfoWidthRef.current)))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }, [])
  const deleteRemoteFile = useCallback(async () => {
    if (!deleteTarget || fileBusy) return
    setFileBusy(true)
    const result = await ssh().deleteFile(sessionId, deleteTarget)
    setFileBusy(false)
    setDeleteTarget(null)
    if (result.success) await loadRemoteDirectory(remotePath)
    showFileResult(result.success, result.message, result.canceled)
  }, [deleteTarget, fileBusy, loadRemoteDirectory, remotePath, sessionId, showFileResult])
  const renameRemoteEntry = useCallback(
    async (entry) => {
      const newName = await showInputDialog({
        title: `重命名${entry.type === 'directory' ? '文件夹' : '文件'}`,
        message: `当前名称：${entry.name}`,
        defaultValue: entry.name,
        placeholder: '请输入新名称',
        confirmLabel: '重命名'
      })
      if (newName === null || newName === entry.name || !connected || fileBusy) return
      setFileBusy(true)
      setFileMessage(null)
      try {
        const result = await ssh().renameFile(sessionId, entry, newName)
        if (result.success) await loadRemoteDirectory(remotePath)
        showFileResult(result.success, result.message)
      } catch (error) {
        showFileResult(false, `重命名失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setFileBusy(false)
      }
    },
    [connected, fileBusy, loadRemoteDirectory, remotePath, sessionId, showFileResult, showInputDialog]
  )
  const clearSubscriptions = useCallback(() => {
    outputSubscriptionRef.current?.()
    closedSubscriptionRef.current?.()
    outputSubscriptionRef.current = null
    closedSubscriptionRef.current = null
  }, [])
  const sshConnectedRef = useRef(false)
  const target = useRef(null),
    pendingLine = useRef(false)
  useEffect(() => {
    if (!connected) {
      preview(null)
      return
    }
    const generation = connectGenerationRef.current
    target.current = {
      id: sessionId,
      pending: () => pendingLine.current,
      valid: () => sshConnectedRef.current && generation === connectGenerationRef.current,
      label: desk.idx + 1 + ' · ' + identity(connection),
      write: async (text) => {
        if (!sshConnectedRef.current || generation !== connectGenerationRef.current) throw Error('连接已更改')
        pendingLine.current = pendingAfter(pendingLine.current, text)
        await backend.ssh.write(sessionId, text)
      }
    }
    desk.live.set(sessionId, target.current)
    return () => {
      desk.live.delete(sessionId)
      target.current = null
    }
  }, [connected, sessionId, desk.idx, connection, start])
  useEffect(() => backend.ssh.onStage?.(sessionId, stage), [sessionId])
  function paste(value) {
    if (!sshConnectedRef.current || !value || !visible.current) return
    if (/[\x00-\x1f\x7f-\x9f]/.test(value)) preview(cleanPaste(value))
    else terminalRef.current?.paste(value)
  }

  const sendInput = useCallback(
    (text) => {
      if (!connected || !sshConnectedRef.current) return
      pendingLine.current = pendingAfter(pendingLine.current, text)
      void ssh()
        .write(sessionId, text)
        .catch((error) => {
          setConnectError(error instanceof Error ? error.message : String(error))
        })
    },
    [connected, sessionId]
  )
  const sendInputRef = useRef(sendInput)
  sendInputRef.current = sendInput
  const resizePty = useCallback(() => {
    const t = terminalRef.current
    if (!t) return
    setCols(t.cols)
    setRows(t.rows)
    if (sshConnectedRef.current) {
      void ssh()
        .resize(sessionId, t.rows, t.cols)
        .catch((error) => {
          console.warn('SSH 终端尺寸同步失败：', error)
        })
    }
  }, [sessionId])
  const disconnect = useCallback(() => {
    if (isDisconnectingRef.current) return
    isDisconnectingRef.current = true
    connectGenerationRef.current += 1
    clearSubscriptions()
    sshConnectedRef.current = false
    void ssh()
      .disconnect(sessionId)
      .catch((error) => {
        console.warn('SSH 断开连接失败：', error)
      })
    setConnected(false)
    setConnecting(false)
    retry(false)
    setConnectError(null)
    setConnectLatency(null)
    useConnectionStore.getState().actions.setConnectionLatency(connection.id, null)
    setTimeout(() => {
      isDisconnectingRef.current = false
    }, 200)
  }, [clearSubscriptions, connection.id, sessionId])
  const connect = useCallback(async () => {
    const t = terminalRef.current
    if (!t) return
    const generation = connectGenerationRef.current + 1
    connectGenerationRef.current = generation
    clearSubscriptions()
    sshConnectedRef.current = false
    isDisconnectingRef.current = false
    if (connectGenerationRef.current > 1)
      t.write('\r\n\x1b[0m── 正在建立新会话 · ' + new Date().toLocaleTimeString() + ' ──\r\n')
    setCwd('')
    track(false)
    stage('正在连接服务器')
    retry(false)
    preview(null)
    setConnected(false)
    setConnecting(true)
    setConnectError(null)
    const sshCfg = connection.ssh
    const host = sshCfg?.host || connection.host
    const port = sshCfg?.port || connection.port || 22
    const username = sshCfg?.username || connection.username
    if (!host) {
      t.write('\r\n\x1b[31mSSH 配置不完整\x1b[0m\r\n')
      setConnecting(false)
      setConnectError('SSH 配置不完整')
      return
    }
    outputSubscriptionRef.current = ssh().onOutput(sessionId, (data) => {
      if (generation !== connectGenerationRef.current) return
      terminalRef.current?.write(data)
      record(log.current, data)
      if (!visible.current) unread(true)
    })
    const startTime = performance.now()
    let result
    try {
      result = await ssh().connect({
        sessionId,
        connectionId: connection.id,
        host,
        port,
        username,
        authType: sshCfg?.authType || 'password',
        password: sshCfg?.password || '',
        privateKeyPath: sshCfg?.privateKeyPath || '',
        passphrase: sshCfg?.passphrase || ''
      })
    } catch (error) {
      result = { success: false, message: error instanceof Error ? error.message : String(error) }
    }
    if (generation !== connectGenerationRef.current) return
    setConnecting(false)
    if (!result.success) {
      clearSubscriptions()
      t.write(`\r\n\x1b[31m连接失败: ${result.message}\x1b[0m\r\n`)
      setConnectError(result.message)
      setConnectLatency(null)
      useConnectionStore.getState().actions.setConnectionLatency(connection.id, null)
      return
    }
    setConnectError(null)
    const elapsed = Math.round(performance.now() - startTime)
    setConnectLatency(elapsed)
    useConnectionStore.getState().actions.setConnectionLatency(connection.id, elapsed)
    closedSubscriptionRef.current = ssh().onClosed(sessionId, () => {
      if (generation !== connectGenerationRef.current) return
      sshConnectedRef.current = false
      if (!isDisconnectingRef.current) {
        terminalRef.current?.write('\r\n\x1b[33m连接已断开\x1b[0m\r\n')
        setConnected(false)
        retry(getPreference('sshReconnect'))
        if (getPreference('sshReconnect'))
          setTimeout(() => {
            if (
              generation === connectGenerationRef.current &&
              terminalRef.current &&
              !isDisconnectingRef.current
            )
              void connect()
          }, 2500)
        setConnectLatency(null)
        setConnectError(null)
        useConnectionStore.getState().actions.setConnectionLatency(connection.id, null)
      }
    })
    pendingLine.current = false
    sshConnectedRef.current = true
    started(Date.now())
    setConnected(true)
    resizePty()
  }, [clearSubscriptions, connection, sessionId, resizePty])
  useEffect(() => {
    const t = terminalRef.current
    if (t) {
      Object.assign(t.options, { fontSize, fontFamily, theme, cursorBlink, cursorStyle, scrollback })
      fitAddonRef.current?.fit()
      resizePty()
    }
  }, [fontSize, fontFamily, terminalTheme, colors, cursorBlink, cursorStyle, scrollback, resizePty])
  useEffect(() => {
    if (filePanelOpen && connected && !(follow && cwd && cwd !== remotePath))
      void loadRemoteDirectory(remotePath)
    if (!connected) {
      setRemoteFiles([])
      setSelectedFile(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePanelOpen, connected])
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const term = new Terminal({
      theme,
      fontSize,
      fontFamily,
      cursorBlink,
      cursorStyle,
      scrollback,
      allowProposedApi: true,
      convertEol: true,
      lineHeight: 1.35,
      cols: 80,
      rows: 24
    })
    const fitAddon = new FitAddon()
    const searchAddon = new SearchAddon()
    // 优先使用 WebGL 渲染，失败或上下文丢失时自动回退到 DOM 渲染器
    term.loadAddon(fitAddon)
    term.loadAddon(searchAddon)
    searchAddonRef.current = searchAddon
    term.open(container)
    let webgl = null
    try {
      webgl = new WebglAddon()
      webgl.onContextLoss(() => {
        webgl?.dispose()
        webgl = null
      })
      term.loadAddon(webgl)
    } catch {
      webgl = null
    }
    term.parser.registerOscHandler(7, (value) => {
      try {
        const url = new URL(value)
        if (url.protocol === 'file:') {
          const path = decodeURIComponent(url.pathname)
          if (path.startsWith('/') && !/[\x00-\x1f]/.test(path)) setCwd(path)
        }
      } catch {}
      return true
    })
    const handlePaste = (e) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      paste(e.clipboardData?.getData('text/plain'))
    }
    container.addEventListener('paste', handlePaste, true)
    const wheel = (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        setFontSize((n) => Math.max(9, Math.min(24, n - Math.sign(e.deltaY))))
      }
    }
    container.addEventListener('wheel', wheel, { passive: false })

    term.onSelectionChange(() => {
      if (getPreference('copySelection') && term.hasSelection())
        navigator.clipboard?.writeText(term.getSelection()).catch(() => {})
    })
    fitAddon.fit()
    term.onData((data) => {
      sendInputRef.current(data)
    })
    term.attachCustomKeyEventHandler((event) => {
      const { ctrlKey, metaKey, key, shiftKey, altKey } = event
      const cmd = (metaKey || (ctrlKey && shiftKey)) && !altKey
      if (event.type !== 'keydown') return true
      if (cmd && ['c', 'v', 'f'].includes(key.toLowerCase())) {
        event.preventDefault()
        if (key.toLowerCase() === 'c') {
          copySelection()
          return false
        }
        if (key.toLowerCase() === 'v') {
          pasteToTerminal()
          return false
        }

        setShowSearch((prev) => !prev)
        return false
      }
      if (ctrlKey && !metaKey && !altKey && !shiftKey && key === 'l') {
        term.clear()
        return false
      }
      if ((ctrlKey || metaKey) && !altKey) {
        if (key === '+' || key === '=') {
          setFontSize((prev) => Math.min(24, prev + 1))
          return false
        }
        if (key === '-') {
          setFontSize((prev) => Math.max(9, prev - 1))
          return false
        }
        if (key === '0') {
          setFontSize(13)
          return false
        }
      }
      return true
    })
    const ro = new ResizeObserver(() => {
      fitAddon.fit()
      resizePty()
    })
    ro.observe(container)
    terminalRef.current = term
    fitAddonRef.current = fitAddon
    connect()
    return () => {
      container.removeEventListener('paste', handlePaste, true)
      container.removeEventListener('wheel', wheel)
      ro.disconnect()
      disconnect()
      webgl?.dispose()
      term.dispose()
      terminalRef.current = null
      fitAddonRef.current = null
      searchAddonRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const handleContextMenu = useCallback((e) => {
    e.preventDefault()
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [])
  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [contextMenu])
  useEffect(() => {
    if (!fileContextMenu) return
    const close = () => setFileContextMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [fileContextMenu])
  const copySelection = useCallback(() => {
    const selection = terminalRef.current?.getSelection()
    if (selection) {
      navigator.clipboard.writeText(selection).catch(() => {})
    }
    closeContextMenu()
  }, [closeContextMenu])
  const pasteToTerminal = useCallback(() => {
    const generation = connectGenerationRef.current
    navigator.clipboard
      .readText()
      .then((t) => {
        if (connectGenerationRef.current === generation) paste(t)
      })
      .catch(() => warn('无法读取剪贴板，请检查权限'))
    closeContextMenu()
  }, [closeContextMenu])
  const clearTerminal = useCallback(() => {
    terminalRef.current?.clear()
    closeContextMenu()
  }, [closeContextMenu])
  const hostLabel =
    (connection.username || connection.ssh?.username || '?') +
    '@' +
    connection.host +
    ':' +
    (connection.port || 22)
  const sizeLabel = useMemo(() => `${cols}×${rows}`, [cols, rows])
  useCommands(desk.active, {
    files: () => changePanel('files'),
    monitor: () => changePanel('info'),
    reconnect: connect
  })
  useEffect(() => {
    if (follow && cwd && cwd !== remotePath && filePanelOpen && active && connected && !fileBusy)
      void loadRemoteDirectory(cwd)
  }, [follow, cwd, filePanelOpen, active, connected])
  useEffect(() => {
    if (desk.active && !editor) terminalRef.current?.focus()
  }, [desk.active, connected])
  const progress = queue.count ? null : downloadDialog && !downloadDialog.result && downloadProgress
  return (
    <section className="ssh-terminal-workspace active nx-pane">
      <div className="nx-toolbar">
        <div className="nx-host" title={identity(connection)}>
          <i className={'nx-ssh-dot ' + sessionStatus} />
          {envLabel[connection.environment] && (
            <b className={connection.environment}>{envLabel[connection.environment]}</b>
          )}
          <strong>{hostLabel}</strong>
        </div>
        <button title="新建独立会话" onClick={() => createSshTerminal(connection)}>
          <Plus />
          <span>会话</span>
        </button>
        <button title="分屏与布局" onClick={desk.layout}>
          <Columns />
          <span>分屏</span>
        </button>
        <button title="搜索终端" onClick={() => setShowSearch((v) => !v)}>
          <MagnifyingGlass />
        </button>
        {[
          [Lightning, 'commands', '命令'],
          [FolderOpen, 'files', '文件']
        ].map(([Icon, key, label]) => (
          <button key={key} title={label} aria-pressed={panel === key} onClick={() => changePanel(key)}>
            <Icon />
            <span>{label}</span>
          </button>
        ))}
        <QueueToggle queue={queue} />
        <button title="监控" aria-pressed={panel === 'info'} onClick={() => changePanel('info')}>
          <ChartLine />
          <span>监控</span>
        </button>
        {desk.count > 1 && (
          <button title={desk.zoom ? '恢复分屏' : '最大化当前分屏'} onClick={desk.toggleZoom}>
            {desk.zoom ? <ArrowsIn /> : <ArrowsOut />}
          </button>
        )}
        <button title="更多操作" onClick={() => more(!menu)}>
          <DotsThree weight="bold" />
        </button>
        {desk.focus && (
          <button title="退出专注模式" onClick={desk.toggleFocus}>
            <ArrowsIn />
          </button>
        )}
        {desk.idx > 0 && (
          <button title="关闭分屏" onClick={desk.close}>
            <X />
          </button>
        )}
      </div>
      {menu && (
        <>
          <div className="nx-dismiss" onClick={() => more(false)} />
          <div
            className="nx-menu"
            onClick={(e) => {
              if (e.target.closest('button:not(.keep)')) more(false)
            }}
          >
            <button onClick={desk.toggleFocus}>{desk.focus ? '退出专注模式' : '专注模式'}</button>
            {desk.count > 1 && <button onClick={desk.broadcast}>同步输入…</button>}
            <button onClick={clearTerminal}>清空终端</button>
            <div className="nx-line">
              <button className="keep" onClick={() => setFontSize((n) => Math.max(9, n - 1))}>
                −
              </button>
              {fontSize}px
              <button className="keep" onClick={() => setFontSize((n) => Math.min(24, n + 1))}>
                ＋
              </button>
            </div>
            <select value={terminalTheme} onChange={(e) => setPreference('terminalTheme', e.target.value)}>
              {Object.entries({
                dark: 'Nexora Dark',
                light: 'Nexora Light',
                one: 'One Dark',
                solar: 'Solarized Dark',
                dracula: 'Dracula',
                github: 'GitHub Dark'
              }).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <div className="nx-line">
              {['background', 'foreground', 'cursor', 'selectionBackground'].map((k, i) => (
                <input
                  key={k}
                  type="color"
                  aria-label={['背景', '文字', '光标', '选区'][i]}
                  title={['背景', '文字', '光标', '选区'][i]}
                  value={theme[k]}
                  onChange={(e) => palette({ ...colors[terminalTheme], [k]: e.target.value })}
                />
              ))}
              <button className="keep" onClick={() => palette({})}>
                还原
              </button>
            </div>
            <button
              onClick={() => {
                if (!recording) log.current = { frames: [], bytes: 0, start: Date.now(), enabled: true }
                else log.current.enabled = false
                toggle(!recording)
              }}
            >
              {recording ? '停止记录' : '开始记录输出（内存）'}
            </button>
            <button disabled={!log.current.frames.length} onClick={() => replay(true)}>
              回放记录
            </button>
            <button
              onClick={() => {
                const b = terminalRef.current.buffer.active
                download(
                  Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true)).join(
                    '\\n'
                  )
                )
              }}
            >
              导出终端文本
            </button>
            {connected ? (
              <button onClick={disconnect}>断开连接</button>
            ) : (
              <button disabled={connecting} onClick={connect}>
                重新连接
              </button>
            )}
          </div>
        </>
      )}
      {notice && <div className="nx-notice">{notice}</div>}
      {active && compose !== null && connected && target.current && (
        <Compose
          initial={cleanPaste(compose)}
          targets={[target.current]}
          close={() => {
            preview(null)
            terminalRef.current?.focus()
          }}
        />
      )}
      {editor && (
        <RemoteEditor
          active={active}
          entry={editor}
          close={() => openEditor(null)}
          online={connected}
          download={downloadRemoteFile}
          sessionId={sessionId}
          dirtyChanged={dirtyChanged}
          refresh={() => loadRemoteDirectory(remotePath)}
        />
      )}
      {active && history && <History log={log.current} close={() => replay(false)} />}
      {/* ── Terminal and File Manager Body ── */}
      <div ref={terminalBodyRef} className="ssh-terminal-body">
        <div className="ssh-terminal-pane" style={{ background: theme.background }}>
          {showSearch && (
            <div className="ssh-search-bar">
              <MagnifyingGlass size={14} />
              <input
                autoFocus
                className="ssh-search-input"
                value={searchQuery}
                placeholder="搜索终端内容…  Enter 下一个 · Shift+Enter 上一个"
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  if (e.target.value && searchAddonRef.current) {
                    searchAddonRef.current.findNext(e.target.value, {
                      incremental: true,
                      caseSensitive: false
                    })
                  } else if (!e.target.value) {
                    terminalRef.current?.clearSelection()
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (e.shiftKey) {
                      searchAddonRef.current?.findPrevious(searchQuery, { caseSensitive: false })
                    } else {
                      searchAddonRef.current?.findNext(searchQuery, { caseSensitive: false })
                    }
                  } else if (e.key === 'Escape') {
                    setShowSearch(false)
                    setSearchQuery('')
                    terminalRef.current?.clearSelection()
                    terminalRef.current?.focus()
                  }
                }}
              />
              <button
                type="button"
                className="ssh-search-nav"
                title="上一个 (Shift+Enter)"
                onClick={() => searchAddonRef.current?.findPrevious(searchQuery, { caseSensitive: false })}
              >
                ↑
              </button>
              <button
                type="button"
                className="ssh-search-nav"
                title="下一个 (Enter)"
                onClick={() => searchAddonRef.current?.findNext(searchQuery, { caseSensitive: false })}
              >
                ↓
              </button>
              <button
                type="button"
                className="ssh-search-close"
                onClick={() => {
                  setShowSearch(false)
                  setSearchQuery('')
                  terminalRef.current?.clearSelection()
                  terminalRef.current?.focus()
                }}
              >
                ✕
              </button>
            </div>
          )}
          <div
            ref={containerRef}
            onContextMenu={(e) => {
              if (getPreference('rightPaste')) {
                e.preventDefault()
                pasteToTerminal()
              } else handleContextMenu(e)
            }}
            className="ssh-xterm-mount"
          />
        </div>

        {showSnippets && (
          <SshSnippetsDrawer
            connection={connection}
            close={() => setPanel('')}
            preview={(v) => (connected ? preview(v) : warn('请先连接服务器'))}
            width={filePanelWidth}
            resize={beginFilePanelResize}
          />
        )}
        {filePanelOpen && (
          <SshFilePanel
            connected={connected}
            queue={queue}
            active={active}
            connection={connection}
            cwd={cwd}
            follow={follow}
            track={track}
            onCommand={fileCommand}
            pathsUpload={pathsUpload}
            fileBusy={fileBusy}
            filePanelWidth={filePanelWidth}
            remotePath={remotePath}
            pathInput={pathInput}
            setPathInput={setPathInput}
            fileFilter={fileFilter}
            setFileFilter={setFileFilter}
            filteredRemoteFiles={filteredRemoteFiles}
            selectedFile={selectedFile}
            setSelectedFile={setSelectedFile}
            deleteTarget={deleteTarget}
            setDeleteTarget={setDeleteTarget}
            fileMessage={fileMessage}
            isDraggingOver={isDraggingOver}
            fileContextMenu={fileContextMenu}
            setFileContextMenu={setFileContextMenu}
            onBeginResize={beginFilePanelResize}
            onClosePanel={() => {
              setPanel('')
              setFileContextMenu(null)
            }}
            onLoadDirectory={loadRemoteDirectory}
            onUploadFiles={uploadRemoteFiles}
            onDeleteFile={deleteRemoteFile}
            onOpenEntry={openRemoteEntry}
            onRenameEntry={renameRemoteEntry}
            onCopyRemotePath={copyRemotePath}
            onCopyFileName={copyFileName}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleFileDrop}
          />
        )}
        {active && queue.open && (
          <Queue queue={queue} online={connected} openRemote={fileBusy ? null : revealRemoteDirectory} />
        )}
        {showServerInfo && connected && (
          <SshServerInfoPanel
            active={active}
            sessionId={sessionId}
            width={serverInfoWidth}
            onBeginResize={beginServerInfoResize}
            onClose={() => setPanel('')}
          />
        )}
      </div>

      {!connected && (
        <div className="nx-offline" role="status">
          {(connecting || retrying) && <div className="ssh-connect-spinner" />}
          <span>
            {connecting
              ? phase
              : retrying
                ? '连接中断，即将重连'
                : connectError || '会话已断开，历史输出仍可搜索和复制'}
          </span>
          <button onClick={connecting || retrying ? disconnect : connect}>
            {connecting || retrying ? '取消' : '重新连接'}
          </button>
        </div>
      )}
      <div className="nx-foot">
        <span>{statusLabel[sessionStatus]}</span>
        <span>SSH · UTF-8</span>
        <span>{sizeLabel}</span>
        {connected && active && <Clock start={start} />}
        {connected && connectLatency != null && <span>建连 {connectLatency} ms</span>}
        {recording && <b>● 记录中</b>}
        {progress && (
          <button onClick={() => setPanel('files')}>
            下载{' '}
            {progress.totalBytes
              ? Math.floor((100 * progress.transferredBytes) / progress.totalBytes) + '%'
              : progress.fileName}
          </button>
        )}
      </div>
      {/* ── Context Menu (Reusing App Theme Variables) ── */}
      {contextMenu &&
        createPortal(
          <div
            className="connection-context-menu ssh-terminal-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" onClick={copySelection}>
              <Copy />
              <span>复制</span>
            </button>
            <button type="button" onClick={pasteToTerminal}>
              <ClipboardText />
              <span>粘贴</span>
            </button>
            <button type="button" onClick={selectAllTerminal}>
              <SelectionAll />
              <span>全选</span>
            </button>
            <span className="context-menu-divider" />
            <button
              type="button"
              onClick={() => {
                setShowSearch(true)
                setContextMenu(null)
              }}
            >
              <MagnifyingGlass />
              <span className="context-menu-label">查找</span>
              <kbd className="key-badge">{navigator.platform.includes('Mac') ? '⌘ F' : 'Ctrl Shift F'}</kbd>
            </button>
            <span className="context-menu-divider" />
            <button type="button" onClick={clearTerminal}>
              <Broom />
              <span>清空终端</span>
            </button>
          </div>,
          document.body
        )}
      {active && downloadDialog && (
        <SshDownloadDialog
          download={downloadDialog}
          progress={downloadProgress}
          canceling={cancelingTransfer === 'download'}
          transferError={downloadError}
          onCancel={() => void cancelFileTransfer('download')}
          onClose={() => setDownloadDialog(null)}
        />
      )}
      {active && inputDialog}
    </section>
  )
}
