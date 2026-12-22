import { useState } from 'react'
import { loadLocal, saveLocal, shellQuote } from './ssh/model'
export const PRESET_SNIPPETS = [
  { label: 'top', description: '实时查看进程和资源占用', cmd: 'top\n' },
  { label: 'htop', description: '交互式查看和管理进程', cmd: 'htop\n' },
  { label: 'systemctl status', description: '补充服务名后查看服务状态', cmd: 'systemctl status ' },
  { label: 'df -h', description: '查看磁盘空间使用情况', cmd: 'df -h\n' },
  { label: 'free -h', description: '查看内存和交换空间', cmd: 'free -h\n' },
  { label: 'netstat -tulpn', description: '查看监听端口及所属进程', cmd: 'netstat -tulpn\n' },
  { label: 'ps aux', description: '查看所有进程的详细信息', cmd: 'ps aux\n' },
  { label: 'tail -f log', description: '持续查看系统日志更新', cmd: 'tail -f /var/log/syslog\n' }
]
export default function Snippets({ connection, preview, close, width, resize }) {
  const [query, filter] = useState('')
  const [draft, edit] = useState(null)
  const [params, set] = useState({})
  const all = loadLocal('snippets', [])
  const stars = loadLocal('stars', [])
  const [, update] = useState(0)
  function save(items) {
    saveLocal('snippets', items)
    edit(null)
  }
  const list = [...all, ...PRESET_SNIPPETS.map((s) => ({ ...s, id: s.label, preset: true, group: '内置' }))]
    .filter(
      (s) =>
        (!s.host || s.host === connection.id) &&
        [s.label, s.group, s.description, s.cmd].join(' ').toLowerCase().includes(query.toLowerCase())
    )
    .sort(
      (a, b) => Number(stars.includes(b.id)) - Number(stars.includes(a.id)) || a.group.localeCompare(b.group)
    )
  const names = [...new Set(Array.from((draft?.cmd || '').matchAll(/\{\{([^{}]+)\}\}/g), (m) => m[1]))]
  return (
    <>
      <div className="ssh-file-resizer" onPointerDown={resize} />
      <aside className="nx-tools" style={{ width }}>
        <header>
          <strong>快捷命令</strong>
          <button
            onClick={() => {
              set({})
              edit({ id: crypto.randomUUID(), label: '', cmd: '', description: '', group: '我的命令' })
            }}
          >
            ＋ 新建
          </button>
          <button onClick={close}>✕</button>
        </header>
        {draft ? (
          <>
            <small>命令保存在本机，请勿存放密码或密钥。</small>
            {['label', 'group', 'description'].map((k, i) => (
              <input
                key={k}
                placeholder={['名称', '分组', '描述'][i]}
                value={draft[k]}
                onChange={(e) => edit({ ...draft, [k]: e.target.value })}
              />
            ))}
            <textarea
              rows={6}
              placeholder="命令参数使用 {{路径}}"
              value={draft.cmd}
              onChange={(e) => edit({ ...draft, cmd: e.target.value })}
            />
            <label>
              <input
                type="checkbox"
                checked={!!draft.host}
                onChange={(e) => edit({ ...draft, host: e.target.checked ? connection.id : null })}
              />{' '}
              仅限当前服务器
            </label>
            {names.map((name) => (
              <input
                key={name}
                placeholder={name + '（按 shell 参数引用）'}
                value={params[name] || ''}
                onChange={(e) => set({ ...params, [name]: e.target.value })}
              />
            ))}
            <footer>
              <button onClick={() => edit(null)}>返回</button>
              {all.some((s) => s.id === draft.id) && (
                <button onClick={() => save(all.filter((s) => s.id !== draft.id))}>删除</button>
              )}
              <button
                disabled={!draft.label.trim() || !draft.cmd.trim()}
                onClick={() => save([...all.filter((s) => s.id !== draft.id), draft])}
              >
                保存
              </button>
              <button
                className="nx-run"
                disabled={!draft.cmd.trim() || names.some((n) => !Object.hasOwn(params, n))}
                onClick={() =>
                  preview(draft.cmd.replace(/\{\{([^{}]+)\}\}/g, (_, n) => shellQuote(params[n])))
                }
              >
                预览
              </button>
            </footer>
          </>
        ) : (
          <>
            <input
              placeholder="搜索名称、分组或命令"
              value={query}
              onChange={(e) => filter(e.target.value)}
            />
            {list.map((s) => (
              <div className="nx-line" key={s.id}>
                <button
                  onClick={() => {
                    saveLocal(
                      'stars',
                      stars.includes(s.id) ? stars.filter((i) => i !== s.id) : [...stars, s.id]
                    )
                    update((n) => n + 1)
                  }}
                >
                  {stars.includes(s.id) ? '★' : '☆'}
                </button>
                <button
                  style={{ flex: 1, textAlign: 'left' }}
                  title={s.cmd}
                  onClick={() => {
                    set({})
                    edit(s.preset ? { ...s, id: crypto.randomUUID(), group: '我的命令' } : s)
                  }}
                >
                  {s.label}
                  <small>
                    {s.group} · {s.description}
                  </small>
                </button>
                <button
                  title="预览与发送"
                  onClick={() => {
                    if (s.cmd.includes('{{')) {
                      set({})
                      edit(s)
                    } else preview(s.cmd)
                  }}
                >
                  ↗
                </button>
              </div>
            ))}
          </>
        )}
      </aside>
    </>
  )
}
