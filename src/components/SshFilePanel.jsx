import { useEffect, useState, useRef } from 'react'
import { loadLocal, saveLocal } from './ssh/model'
import { useDrop } from './ssh/Transfers'
import { usePreference, setPreference } from '../stores/usePreferences'
import { createPortal } from 'react-dom'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { useOverlayLock } from '../stores/useOverlayStore'
import {
  ArrowUp,
  ArrowsClockwise,
  Copy,
  DownloadSimple,
  File,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  PencilSimple,
  Trash,
  UploadSimple,
  X
} from '@phosphor-icons/react'
const formatFileSize = (bytes) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}
const formatFileTime = (timestamp) =>
  new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(timestamp)
function DeleteFileDialog({ entry, busy, connected, cancel, confirm }) {
  const cancelButton = useRef(null)
  const directory = entry.type === 'directory'
  const Icon = directory ? Folder : File
  useOverlayLock()
  useDialogFocus(cancelButton, cancel)
  return createPortal(
    <div className="confirm-dialog-backdrop ssh-delete-backdrop" onMouseDown={cancel}>
      <section
        className="confirm-dialog ssh-delete-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ssh-delete-title"
        aria-describedby="ssh-delete-target ssh-delete-warning"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="confirm-dialog-close" aria-label="关闭确认窗口" onClick={cancel}>
          <X />
        </button>
        <div className="confirm-dialog-icon"><Trash weight="fill" /></div>
        <div className="confirm-dialog-copy">
          <h2 id="ssh-delete-title">{directory ? '删除远程文件夹？' : '删除远程文件？'}</h2>
          <p className="confirm-dialog-message" id="ssh-delete-warning">
            {directory && <span>仅支持删除空目录。</span>}
            <span>删除后无法恢复。</span>
          </p>
        </div>
        <div className="ssh-delete-target" id="ssh-delete-target">
          <Icon size={20} weight="duotone" aria-hidden="true" />
          <div>
            <strong>{entry.name}</strong>
            <code>{entry.path}</code>
          </div>
        </div>
        <footer className="confirm-dialog-actions">
          <button type="button" ref={cancelButton} className="confirm-dialog-cancel" onClick={cancel}>
            取消
          </button>
          <button type="button" className="confirm-dialog-danger" disabled={busy || !connected}
            onClick={() => void confirm()}>
            确认删除
          </button>
        </footer>
      </section>
    </div>,
    document.body
  )
}

export default function SshFilePanel({
  connected,
  queue,
  active,
  connection,
  cwd,
  follow,
  track,
  onCommand,
  pathsUpload,
  fileBusy,
  filePanelWidth,
  remotePath,
  pathInput,
  setPathInput,
  fileFilter,
  setFileFilter,
  filteredRemoteFiles,
  selectedFile,
  setSelectedFile,
  deleteTarget,
  setDeleteTarget,
  fileMessage,
  isDraggingOver,
  fileContextMenu,
  setFileContextMenu,
  onBeginResize,
  onClosePanel,
  onLoadDirectory,
  onUploadFiles,
  onDeleteFile,
  onOpenEntry,
  onRenameEntry,
  onCopyRemotePath,
  onCopyFileName,
  onDragOver,
  onDragLeave,
  onDrop
}) {
  const panel = useRef(null)
  useDrop(panel, active && connected && !fileBusy, pathsUpload)
  const hidden = usePreference('hiddenFiles')
  const key = 'favorites.' + connection.id
  const [favorites, set] = useState(() => loadLocal(key, []))
  const [multi, select] = useState([])
  useEffect(() => {
    select([])
    setSelectedFile(null)
  }, [remotePath, fileFilter, hidden])
  function star() {
    const list = favorites.includes(remotePath)
      ? favorites.filter((p) => p !== remotePath)
      : [...favorites, remotePath]
    saveLocal(key, list)
    set(list)
  }
  function pick(e, entry) {
    let next = [entry]
    if (e.metaKey || e.ctrlKey)
      next = multi.some((x) => x.path === entry.path)
        ? multi.filter((x) => x.path !== entry.path)
        : [...multi, entry]
    if (e.shiftKey && selectedFile) {
      const a = filteredRemoteFiles.indexOf(selectedFile),
        b = filteredRemoteFiles.indexOf(entry)
      if (a >= 0) next = filteredRemoteFiles.slice(Math.min(a, b), Math.max(a, b) + 1)
    }
    select(next)
    setSelectedFile(next.at(-1) || null)
  }
  const chosen = multi.filter((x) => filteredRemoteFiles.includes(x))

  return (
    <>
      <div className="ssh-file-resizer" title="拖动调整文件面板宽度" onPointerDown={onBeginResize} />
      <aside
        ref={panel}
        className="ssh-file-panel"
        style={{ width: filePanelWidth, flexBasis: filePanelWidth }}
      >
        <header>
          <strong>
            <FolderOpen size={15} weight="fill" />
            文件管理
          </strong>
          <div className="ssh-file-header-actions">
            <button
              type="button"
              title="刷新"
              aria-label="刷新文件列表"
              disabled={!connected || fileBusy}
              onClick={() => void onLoadDirectory(remotePath)}
            >
              <ArrowsClockwise />
            </button>
            <button type="button" title="关闭文件管理" aria-label="关闭文件管理" onClick={onClosePanel}>
              <X />
            </button>
          </div>
        </header>
        <div className="ssh-file-path">
          <button
            type="button"
            title="返回上级目录"
            disabled={!connected || remotePath === '/'}
            onClick={() => void onLoadDirectory(remotePath === '/' ? '/' : `${remotePath}/..`)}
          >
            <ArrowUp />
          </button>
          <input
            className="ssh-file-path-input"
            aria-label="远程目录路径"
            title={remotePath}
            value={pathInput}
            disabled={!connected}
            placeholder="输入远程目录路径"
            spellCheck={false}
            onChange={(event) => setPathInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                if (!fileBusy) void onLoadDirectory(pathInput.trim() || '/')
              }
            }}
          />
          <button
            type="button"
            className="ssh-file-path-go"
            disabled={!connected || fileBusy || !pathInput.trim()}
            onClick={() => void onLoadDirectory(pathInput.trim())}
          >
            前往
          </button>
        </div>
        <div className="nx-actions">
          <button title="收藏目录" onClick={star}>
            {favorites.includes(remotePath) ? '★' : '☆'}
          </button>
          <select
            aria-label="收藏目录"
            style={{ maxWidth: 104 }}
            value=""
            onChange={(e) => onLoadDirectory(e.target.value)}
            disabled={fileBusy || !connected}
          >
            <option value="" disabled>
              常用目录
            </option>
            {favorites.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <label>
            <input
              type="checkbox"
              checked={hidden}
              onChange={(e) => setPreference('hiddenFiles', e.target.checked)}
            />
            隐藏文件
          </label>
          <label title={cwd || '需远端 shell 发送 OSC 7 目录信息'}>
            <input
              type="checkbox"
              checked={follow}
              disabled={!cwd && !follow}
              onChange={(e) => track(e.target.checked)}
            />
            跟随
          </label>
          <button disabled={fileBusy || !connected} onClick={() => onCommand('create')}>
            ＋ 文件
          </button>
          <button disabled={fileBusy || !connected} onClick={() => onCommand('mkdir')}>
            ＋ 目录
          </button>
          <button disabled={fileBusy || !connected} onClick={() => onUploadFiles(true)}>
            上传目录
          </button>
          <button disabled={!connected} onClick={() => onCommand('cd')}>
            终端定位
          </button>
        </div>
        <div className="ssh-file-toolbar">
          <button type="button" disabled={!connected || fileBusy} onClick={() => void onUploadFiles()}>
            <UploadSimple />
            上传
          </button>
          <button
            type="button"
            disabled={!connected || !selectedFile || fileBusy}
            onClick={() =>
              queue.push(
                (chosen.length ? chosen : [selectedFile]).map((entry) => ({ entry, name: entry.name }))
              )
            }
          >
            <DownloadSimple />
            下载 {chosen.length || ''}
          </button>
          <button
            type="button"
            className="danger"
            disabled={!selectedFile || fileBusy || chosen.length > 1 || !connected}
            onClick={() => setDeleteTarget(selectedFile)}
          >
            <Trash />
            删除
          </button>
        </div>
        <div className="ssh-file-search-box">
          <MagnifyingGlass size={13} />
          <input
            className="ssh-file-search-input"
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            placeholder="搜索当前目录文件..."
          />
        </div>
        {fileMessage && <div className={`ssh-file-message ${fileMessage.type}`}>{fileMessage.text}</div>}
        <div
          className={`ssh-file-list${isDraggingOver ? ' drag-over' : ''}`}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={(e) => void onDrop(e)}
        >
          {isDraggingOver && (
            <div className="ssh-drag-overlay">
              <UploadSimple size={30} />
              <span>释放以上传文件</span>
            </div>
          )}
          {fileBusy && !filteredRemoteFiles.length ? (
            <div className="ssh-file-empty">正在读取目录…</div>
          ) : (
            filteredRemoteFiles.map((entry) => (
              <button
                type="button"
                key={entry.path}
                className={chosen.includes(entry) ? 'selected' : ''}
                title={entry.path}
                onClick={(e) => pick(e, entry)}
                onDoubleClick={() => {
                  if (!fileBusy && connected) void onOpenEntry(entry)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  select([entry])
                  setSelectedFile(entry)
                  setFileContextMenu({
                    x: Math.min(event.clientX, window.innerWidth - 170),
                    y: Math.min(event.clientY, window.innerHeight - 350),
                    entry
                  })
                }}
              >
                {entry.type === 'directory' ? <Folder weight="fill" /> : <File />}
                <span>
                  <strong>{entry.name}</strong>
                  <small>
                    {entry.type === 'directory' ? '文件夹' : formatFileSize(entry.size)} ·{' '}
                    {formatFileTime(entry.modifiedAt)} · {entry.mode}
                  </small>
                </span>
              </button>
            ))
          )}
          {!fileBusy && !filteredRemoteFiles.length && <div className="ssh-file-empty">此目录为空</div>}
        </div>
      </aside>
      {active && deleteTarget && (
        <DeleteFileDialog
          entry={deleteTarget}
          busy={fileBusy}
          connected={connected}
          cancel={() => setDeleteTarget(null)}
          confirm={onDeleteFile}
        />
      )}
      {fileContextMenu &&
        createPortal(
          <div
            className="connection-context-menu ssh-file-context-menu"
            style={{
              left: Math.max(0, fileContextMenu.x),
              top: Math.max(0, fileContextMenu.y),
              maxHeight: '95vh',
              overflow: 'auto'
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" onClick={() => void onOpenEntry(fileContextMenu.entry)}>
              <FolderOpen />
              打开
            </button>
            {Object.entries({
              chmod: '修改权限',
              archive: '压缩为 tar.gz',
              ...(fileContextMenu.entry.type === 'directory'
                ? { cd: '在终端定位' }
                : /\.(tar|tgz|tar\.gz)$/i.test(fileContextMenu.entry.name)
                  ? { extract: '解压到新目录' }
                  : {})
            }).map(([id, label]) => (
              <button
                disabled={fileBusy || !connected}
                key={id}
                onClick={() => onCommand(id, fileContextMenu.entry)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              disabled={!connected || fileBusy}
              onClick={() => {
                const entry = fileContextMenu.entry
                setFileContextMenu(null)
                void onRenameEntry(entry)
              }}
            >
              <PencilSimple />
              重命名
            </button>
            <button
              type="button"
              disabled={!connected || fileBusy}
              onClick={() => {
                setSelectedFile(fileContextMenu.entry)
                setFileContextMenu(null)
                queue.push([{ entry: fileContextMenu.entry, name: fileContextMenu.entry.name }])
              }}
            >
              <DownloadSimple />
              下载
            </button>
            <span className="context-menu-divider" />
            <button type="button" onClick={() => onCopyRemotePath(fileContextMenu.entry.path)}>
              <Copy />
              复制路径
            </button>
            <button type="button" onClick={() => onCopyFileName(fileContextMenu.entry.name)}>
              <Copy />
              复制文件名
            </button>
            <span className="context-menu-divider" />
            <button
              type="button"
              className="danger"
              disabled={fileBusy}
              onClick={() => {
                setDeleteTarget(fileContextMenu.entry)
                setFileContextMenu(null)
              }}
            >
              <Trash />
              删除
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
