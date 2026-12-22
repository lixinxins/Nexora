import { useRef, useState } from 'react'
import { ArrowLeft, Folders } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useToast } from '../contexts/ToastContext'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { useConnectionStore } from '../stores/useConnectionStore'
import { connectionSection } from '../utils/workspace-sections'

export default function ConnectionGroupMembers({ group, onBack, onSaved }) {
  const connections = useConnectionStore((s) => s.connections)
  const rows = connections.filter((c) => connectionSection(c) === group.category)
  const [selected, setSelected] = useState(
    () => new Set(rows.filter((c) => c.groupId === group.id).map((c) => c.id))
  )
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { showToast } = useToast()
  const input = useRef(null)
  useDialogFocus(input, () => {
    if (!saving) onBack()
  })
  const term = search.trim().toLowerCase()
  const visible = rows.filter((c) =>
    [c.name, c.engine, c.groupName, c.host].some((text) => text?.toLowerCase().includes(term))
  )
  const added = rows.filter((c) => selected.has(c.id) && c.groupId !== group.id)
  const removed = rows.filter((c) => !selected.has(c.id) && c.groupId === group.id)
  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setError('')
  }
  async function apply() {
    if (saving || !(added.length + removed.length)) return
    setSaving(true)
    setError('')
    try {
      const res = await backend.connections.updateGroupMembers(
        group.id,
        added.map((c) => c.id),
        removed.map((c) => c.id)
      )
      if (!res.success) throw Error(res.message)
      showToast('success', '连接分组已更新')
      onSaved()
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }
  return (
    <div className="dialog-backdrop connection-group-dialog-backdrop">
      <section
        className="connection-group-dialog group-manager"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-members-title"
      >
        <header>
          <span>
            <Folders />
          </span>
          <div>
            <h2 id="group-members-title">管理连接</h2>
            <p className="group-manager-name" translate="no" title={group.name}>
              {group.name}
            </p>
          </div>
          <button type="button" disabled={saving} onClick={onBack} aria-label="返回分组管理" title="返回分组管理">
            <ArrowLeft />
          </button>
        </header>
        <div className="group-manager-body">
          <div className="group-manager-toolbar">
            <input
              type="search"
              ref={input}
              aria-label="搜索连接"
              placeholder="搜索连接名称、主机、类型或分组"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <p className="nx-members-help">
            勾选将连接移入此组，取消勾选将连接移至未分组。每个连接只能属于一个分组。
          </p>
          <div className="nx-members-list">
            {visible.map((c) => (
              <label key={c.id}>
                <input
                  type="checkbox"
                  checked={selected.has(c.id)}
                  disabled={saving}
                  onChange={() => toggle(c.id)}
                />
                <span translate="no" title={c.name}>
                  {c.name}
                </span>
                <small translate="no">{c.engine}</small>
                <span title={c.groupName} translate={c.groupName ? 'no' : undefined}>
                  {c.groupName || '未分组'}
                </span>
              </label>
            ))}
            {!visible.length && (
              <p className="group-manager-empty">{rows.length ? '没有匹配的连接' : '暂无连接'}</p>
            )}
          </div>
          {error && (
            <div role="alert" className="group-manager-error">
              {error}
            </div>
          )}
        </div>
        <footer>
          <span className="nx-members-count" aria-live="polite">
            <span>移入</span> {added.length} · <span>移出</span> {removed.length}
          </span>
          <button className="cancel-button" type="button" disabled={saving} onClick={onBack}>
            取消
          </button>
          <button
            className="save-button"
            type="button"
            disabled={saving || !(added.length + removed.length)}
            onClick={apply}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
      </section>
    </div>
  )
}
