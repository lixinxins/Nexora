import {
  ArrowsDownUp,
  Broom,
  X,
  CheckCircle,
  Clock,
  DownloadSimple,
  FolderOpen,
  HardDrives,
  UploadSimple,
  WarningCircle,
  XCircle
} from '@phosphor-icons/react'
import { useState, useEffect, useRef } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { isTauri } from '@tauri-apps/api/core'
import { backend } from '@/services/backend'
export function useTransfers({ sessionId, connected, remotePath, refresh }) {
  const [jobs, set] = useState([])
  const [open, show] = useState(false)
  const toggleRef = useRef(null)
  const running = useRef(false)
  const stopped = useRef(false)
  const alive = useRef(true)
  const [progress, report] = useState(null)
  const [epoch, step] = useState(0)
  const pending = useRef([])
  const latest = useRef(null)
  latest.current = { remotePath, refresh }
  useEffect(() => {
    alive.current = true
    const off = [
      backend.ssh.onDownloadProgress(sessionId, report),
      backend.ssh.onUploadProgress(sessionId, report)
    ]
    return () => {
      alive.current = false
      pending.current = []
      off.forEach((f) => f())
    }
  }, [sessionId])
  function push(list) {
    const batch = list.map((item) => ({
      ...item,
      message: undefined,
      bytes: undefined,
      localPaths: undefined,
      id: crypto.randomUUID(),
      status: '等待'
    }))
    pending.current.push(...batch)
    set((old) => [
      ...old
        .filter((j) => ['等待', '传输中'].includes(j.status))
        .concat(old.filter((j) => !['等待', '传输中'].includes(j.status)).slice(-15)),
      ...batch
    ])
    step((n) => n + 1)
  }
  function mark(job, status, message, result) {
    set((old) =>
      old.map((j) =>
        j.id === job.id
          ? {
              ...j,
              status,
              message,
              name: result?.fileName || j.name,
              bytes: result?.bytes,
              localPaths: result?.localPaths || (result?.localPath ? [result.localPath] : [])
            }
          : j
      )
    )
  }
  function cancel(job) {
    if (job.status === '等待') {
      pending.current = pending.current.filter((j) => j.id !== job.id)
      mark(job, '已取消')
      return
    }
    stopped.current = true
    backend.ssh.cancelFileTransfer(sessionId, job.entry ? 'download' : 'upload')
  }
  useEffect(() => {
    if (!connected) {
      for (const j of pending.current) mark(j, '已取消')
      pending.current = []
      return
    }
    if (running.current) return
    const job = pending.current.shift()
    if (!job) return
    running.current = true
    stopped.current = false
    report(null)
    mark(job, '传输中')
    async function run() {
      try {
        const api = backend.ssh
        const result = await (job.entry
          ? api.downloadFile(sessionId, job.entry)
          : job.local
            ? api.uploadFilePath(sessionId, job.dir, job.local)
            : job.folder
              ? api.uploadDirectory(sessionId, job.dir)
              : api.uploadFiles(sessionId, job.dir))
        mark(
          job,
          result.success ? '完成' : stopped.current || result.canceled ? '已取消' : '失败',
          result.message,
          result
        )
        if (result.success && !job.entry && alive.current && latest.current.remotePath === job.dir)
          await latest.current.refresh(job.dir)
      } catch (e) {
        mark(job, '失败', e.message)
      } finally {
        running.current = false
        report(null)
        step((n) => n + 1)
      }
    }
    run()
  }, [connected, epoch, sessionId])
  return {
    jobs,
    toggleRef,
    open,
    show,
    progress,
    push,
    cancel,
    removeFinished(id) {
      set((old) => old.filter((job) => job.id !== id || activeJob(job)))
    },
    removeAllFinished() {
      set((old) => old.filter(activeJob))
      if (!jobs.some(activeJob)) show(false)
    },
    count: jobs.filter(activeJob).length
  }
}
const activeJob = (job) => job.status === '等待' || job.status === '传输中'
function sizeText(bytes) {
  if (bytes == null) return ''
  const index = Math.min(4, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)))
  return Number((bytes / 1024 ** index).toFixed(1)) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][index]
}
export function QueueToggle({ queue }) {
  const failed = queue.jobs.filter((j) => j.status === '失败').length
  const count = queue.count || failed || queue.jobs.length
  const label = queue.count ? queue.count + ' 项进行中' : failed ? failed + ' 项失败' : count + ' 项'
  return (
    <button
      ref={queue.toggleRef}
      className="nx-transfer-toggle"
      title={'传输任务 · ' + label}
      aria-label={'传输任务 · ' + label}
      aria-expanded={queue.open}
      onClick={() => queue.show(!queue.open)}
    >
      <ArrowsDownUp />
      <span>传输</span>
      {count > 0 && (
        <b className={queue.count ? 'nx-running' : failed ? 'nx-failed' : ''}>
          {count > 99 ? '99+' : count}
        </b>
      )}
    </button>
  )
}
function Task({ job, progress, queue, online, openRemote }) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const paths = job.localPaths || []
  const revealLabel = navigator.platform.includes('Mac') ? '在 Finder 中显示' : '打开所在目录'
  async function reveal(path) {
    if (!path || opening) return
    setError('')
    setOpening(true)
    try {
      if (!backend.showItemInFolder) throw Error('请在桌面端打开所在目录')
      await backend.showItemInFolder(path)
    } catch (e) {
      setError(e.message || String(e))
    } finally {
      setOpening(false)
    }
  }

  const upload = !job.entry
  const active = activeJob(job)
  const done = job.status === '完成'
  const failed = job.status === '失败'
  const name = progress?.fileName || job.name
  const pct =
    progress?.totalBytes > 0
      ? Math.min(100, Math.floor((progress.transferredBytes * 100) / progress.totalBytes))
      : null
  const bytes = job.bytes ?? (job.entry?.type === 'file' ? job.entry.size : null)
  const Icon = upload ? UploadSimple : DownloadSimple
  const Status = done ? CheckCircle : failed ? WarningCircle : active ? Clock : XCircle
  return (
    <li className="nx-task">
      <span className={upload ? 'nx-up' : 'nx-down'}>
        <Icon size={15} weight="bold" />
        {upload ? '上传' : '下载'}
      </span>
      <div className="nx-task-file">
        <span title={name}>{name}</span>
        {failed && job.message && <small>{job.message}</small>}
        {error && <small role="alert">{error}</small>}
      </div>
      <div className="nx-task-size">
        {pct != null ? (
          <>
            <progress aria-label={name + ' 当前文件进度'} max={100} value={pct} />
            {pct}%
          </>
        ) : (
          sizeText(bytes)
        )}
      </div>
      <span
        className={'nx-task-status ' + (done ? 'nx-done' : failed ? 'nx-failed' : active ? 'nx-active' : '')}
      >
        <Status size={15} weight={done ? 'fill' : 'regular'} />
        {done ? '已完成' : job.status}
      </span>
      <div className="nx-task-action">
        {active ? (
          <button onClick={() => queue.cancel(job)}>取消</button>
        ) : !done ? (
          <button disabled={!online} onClick={() => queue.push([job])}>
            重试
          </button>
        ) : (
          <>
            {upload && (
              <button
                disabled={!online || !openRemote}
                title={'打开远程目录 · ' + job.dir}
                aria-label="打开远程目录"
                onClick={() => {
                  queue.show(false)
                  openRemote(job.dir)
                }}
              >
                <HardDrives />
              </button>
            )}
            {paths.length === 1 && (
              <button
                disabled={opening}
                title={revealLabel + ' · ' + paths[0]}
                aria-label={revealLabel}
                onClick={() => reveal(paths[0])}
              >
                <FolderOpen />
                <span>{revealLabel}</span>
              </button>
            )}
            {paths.length > 1 && (
              <label className="nx-reveal-picker" title={revealLabel}>
                <FolderOpen />
                <span>{revealLabel}</span>
                <select
                  aria-label={revealLabel}
                  value=""
                  disabled={opening}
                  onChange={(e) => reveal(e.target.value)}
                >
                  <option value="" disabled>
                    选择本地文件
                  </option>
                  {paths.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {!active && (
          <button
            type="button"
            className="nx-task-remove"
            title="移除任务记录"
            aria-label={'移除任务记录 · ' + name}
            onClick={() => queue.removeFinished(job.id)}
          >
            <X weight="bold" />
          </button>
        )}
      </div>
    </li>
  )
}
export function Queue({ queue, online, openRemote }) {
  const panel = useRef(null)
  const { show, toggleRef } = queue
  useEffect(() => {
    function dismiss(event) {
      if (!panel.current?.contains(event.target) && !toggleRef.current?.contains(event.target)) show(false)
    }
    function escape(event) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      show(false)
      toggleRef.current?.focus()
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [show, toggleRef])
  const finished = queue.jobs.filter((j) => !activeJob(j))
  const active = queue.jobs.filter(activeJob)
  const running = active.filter((j) => j.status === '传输中').length
  return (
    <section ref={panel} className="nx-queue" aria-label="传输任务">
      <header>
        <ArrowsDownUp size={16} weight="bold" />
        <strong>传输任务</strong>
        <span aria-live="polite">
          {active.length
            ? [
                running && running + ' 项传输中',
                active.length > running && active.length - running + ' 项等待'
              ]
                .filter(Boolean)
                .join(' · ')
            : '共 ' + finished.length + ' 项'}
        </span>
        {finished.length > 0 && (
          <button onClick={queue.removeAllFinished} title="移除全部已结束的任务记录，保留文件和未完成的传输">
            <Broom />
            全部移除
          </button>
        )}
        <button onClick={() => queue.show(false)} title="收起传输任务" aria-label="收起传输任务">
          <X weight="bold" />
        </button>
      </header>
      {!queue.jobs.length && <div className="nx-queue-empty">暂无传输任务</div>}
      <ul>
        {[...active, ...finished.reverse()].map((j) => (
          <Task
            key={j.id}
            job={j}
            progress={j.status === '传输中' ? queue.progress : null}
            queue={queue}
            online={online}
            openRemote={openRemote}
          />
        ))}
      </ul>
    </section>
  )
}
export function useDrop(panel, enabled, upload) {
  const cb = useRef(upload)
  cb.current = upload
  useEffect(() => {
    if (!enabled || !isTauri()) return
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type !== 'drop' || !panel.current) return
      const { x, y } = payload.position
      if (panel.current.contains(document.elementFromPoint(x / devicePixelRatio, y / devicePixelRatio)))
        cb.current(payload.paths)
    })
    return () => {
      off.then((f) => f())
    }
  }, [enabled, panel])
}
