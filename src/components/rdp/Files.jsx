import { useEffect, useState } from 'react'
import { backend } from '../../services/backend'
import { FolderOpen, ArrowsClockwise, DownloadSimple, Plus, X } from '@phosphor-icons/react'

export default function Files({ id, close }) {
  const [files, set] = useState([]),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [local, save] = useState('')
  async function run(op, name) {
    if (busy) return
    wait(true)
    fail('')
    try {
      if (op === 'locate') {
        await backend.showItemInFolder(local)
        return
      }
      const result = await backend.rdp.files(id, op, name)
      if (result.canceled) return
      if (!result.success) throw Error(result.message)
      if (result.localPath) save(result.localPath)
      if (op === 'put') {
        const next = await backend.rdp.files(id, 'list')
        if (!next.success) throw Error(next.message)
        set(next.entries)
      }
      if (op === 'list') set(result.entries)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    run('list')
  }, [id])
  return (
    <aside className="rd-files">
      <header>
        <strong>文件交换</strong>
        <button disabled={busy} title="刷新" onClick={() => run('list')}>
          <ArrowsClockwise />
        </button>
        <button title="关闭" onClick={close}>
          <X />
        </button>
      </header>
      <p>在 Windows 资源管理器打开下方共享目录。把文件复制到这里后，刷新列表即可另存到本机。</p>
      <code>{'\\\\tsclient\\Nexora'}</code>
      <div>
        <button disabled={busy} onClick={() => run('put')}>
          <Plus />
          添加文件
        </button>
        <button disabled={busy} onClick={() => run('reveal')}>
          <FolderOpen />
          本地目录
        </button>
      </div>
      {busy && <progress />}
      {error && <p role="alert">{error}</p>}
      {local && <button onClick={() => run('locate')}>定位另存的文件</button>}
      {files.map((f) => (
        <div key={f.name}>
          <span title={f.name}>{f.name}</span>
          <small>{Math.ceil(f.size / 1024)} KiB</small>
          <button title="另存到本地" disabled={busy} onClick={() => run('get', f.name)}>
            <DownloadSimple />
          </button>
        </div>
      ))}
    </aside>
  )
}
