import { backend } from '@/services/backend'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Users, PencilSimple, Plus, Trash, X } from '@phosphor-icons/react'
import ConnectionGroupMembers from './ConnectionGroupMembers'
import CreateConnectionGroupDialog from './CreateConnectionGroupDialog'
export default function ConnectionGroupDialog({ category, onClose, onChanged, initialCreating = false }) {
  const [groups, setGroups] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [members, setMembers] = useState(null)
  const [editing, setEditing] = useState(null)
  const [creating, setCreating] = useState(initialCreating)
  const [name, setName] = useState('')
  const categoryName = category === 'ssh' ? '远程连接' : '数据库连接'
  const [deleting, setDeleting] = useState(null)
  const nameInput = useRef(null)
  const busy = saving || loading
  const loadGroups = useCallback(async () => {
    setLoading(true)
    try {
      setGroups((await backend.connections.listGroups()).filter((group) => group.category === category))
    } catch (error) {
      setError(error instanceof Error ? error.message : '加载分组失败')
    } finally {
      setLoading(false)
    }
  }, [category])
  useEffect(() => {
    void loadGroups()
  }, [loadGroups])
  useEffect(() => {
    if (editing) nameInput.current?.focus()
  }, [editing])
  const startEditing = (group) => {
    setEditing(group)
    setName(group.name)
    setDeleting(null)
    setError('')
  }
  const submit = async (event) => {
    event.preventDefault()
    if (!editing || busy) return
    const normalized = name.trim()
    if (!normalized) {
      setError('请输入分组名称')
      return
    }
    if (groups.some((group) => group.name === normalized && group.id !== editing.id)) {
      setError('分组名称已存在')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await backend.connections.renameGroup(editing.id, normalized)
      if (!result.success) {
        setError(result.message)
        return
      }
      setEditing(null)
      setSearch('')
      onChanged()
      await loadGroups()
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存分组失败')
    } finally {
      setSaving(false)
    }
  }
  const deleteGroup = async () => {
    if (!deleting || busy) return
    setSaving(true)
    setError('')
    try {
      const result = await backend.connections.deleteGroup(deleting.id)
      if (!result.success) {
        setError(result.message)
        return
      }
      setDeleting(null)
      onChanged()
      await loadGroups()
    } catch (error) {
      setError(error instanceof Error ? error.message : '删除分组失败')
    } finally {
      setSaving(false)
    }
  }
  if (members)
    return (
      <ConnectionGroupMembers
        group={members}
        onBack={() => setMembers(null)}
        onSaved={() => {
          setMembers(null)
          onChanged()
          void loadGroups()
        }}
      />
    )
  const visibleGroups = groups.filter((group) =>
    group.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  )
  return (
    <>
      <div
        className="dialog-backdrop connection-group-dialog-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving && !creating) onClose()
        }}
      >
        <section
          className="connection-group-dialog group-manager"
          inert={creating}
          role="dialog"
          aria-modal={!creating}
          aria-labelledby="group-manager-title"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            if (saving) return
            if (deleting) setDeleting(null)
            else if (editing) setEditing(null)
            else onClose()
          }}
        >
          <header>
            <span>
              <FolderOpen weight="fill" />
            </span>
            <div>
              <h2 id="group-manager-title">{category === 'ssh' ? '远程连接分组管理' : '数据库连接分组管理'}</h2>
            </div>
            <button type="button" onClick={onClose} disabled={saving} aria-label="关闭">
              <X />
            </button>
          </header>
          <div className="group-manager-body">
            <div className="group-manager-toolbar">
              <input
                autoFocus
                aria-label="搜索分组"
                placeholder="搜索分组名称"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className="save-button"
                disabled={busy}
                onClick={() => {
                  setCreating(true)
                  setEditing(null)
                  setDeleting(null)
                  setError('')
                }}
              >
                <Plus />
                新增分组
              </button>
            </div>
            {editing && (
              <form className="group-manager-form" onSubmit={(event) => void submit(event)}>
                <strong>重命名分组</strong>
                <div className="group-manager-fields">
                  <label>
                    分组名称
                    <input
                      ref={nameInput}
                      maxLength={30}
                      value={name}
                      disabled={saving}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="最多输入 30 个字符"
                    />
                  </label>
                  <label>
                    分组类型
                    <input readOnly value={categoryName} />
                  </label>
                </div>
                <div className="group-manager-actions">
                  <button
                    type="button"
                    className="cancel-button"
                    disabled={saving}
                    onClick={() => setEditing(null)}
                  >
                    取消
                  </button>
                  <button type="submit" className="save-button" disabled={busy || !name.trim()}>
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
              </form>
            )}
            {deleting && (
              <div className="group-manager-delete" role="alert">
                <p>确定要删除分组【{deleting.name}】吗？</p>
                <small>分组内的连接将移至未分组，连接配置会保留。</small>
                <div className="group-manager-actions">
                  <button
                    type="button"
                    className="cancel-button"
                    disabled={saving}
                    onClick={() => setDeleting(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="group-manager-danger"
                    disabled={busy}
                    onClick={() => void deleteGroup()}
                  >
                    {saving ? '删除中…' : '确认删除分组'}
                  </button>
                </div>
              </div>
            )}
            {error && (
              <div className="group-manager-error" role="alert">
                {error}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('')
                    void loadGroups()
                  }}
                >
                  重新加载
                </button>
              </div>
            )}
            <div className="group-manager-list nx-connection-groups" aria-busy={loading}>
              <table>
                <thead>
                  <tr>
                    <th>分组名称</th>
                    <th>连接数</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={3} className="group-manager-empty">
                        加载中…
                      </td>
                    </tr>
                  ) : visibleGroups.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="group-manager-empty">
                        {groups.length ? '没有匹配的分组' : '暂无分组'}
                      </td>
                    </tr>
                  ) : (
                    visibleGroups.map((group) => (
                      <tr key={group.id}>
                        <td className="group-manager-name" translate="no" title={group.name}>
                          {group.name}
                        </td>
                        <td>{group.connectionCount}</td>
                        <td>
                          <div className="group-manager-row-actions">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditing(null)
                                setDeleting(null)
                                setError('')
                                setMembers(group)
                              }}
                            >
                              <Users />
                              管理连接
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              title="重命名分组"
                              aria-label={`重命名分组 ${group.name}`}
                              onClick={() => startEditing(group)}
                            >
                              <PencilSimple />
                              编辑
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              className="group-manager-danger"
                              aria-label={`删除分组 ${group.name}`}
                              onClick={() => {
                                setDeleting(group)
                                setEditing(null)
                                setError('')
                              }}
                            >
                              <Trash />
                              删除
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <footer>
            <button type="button" className="cancel-button" onClick={onClose} disabled={saving}>
              关闭
            </button>
          </footer>
        </section>
      </div>
      {creating && (
        <CreateConnectionGroupDialog
          groups={groups}
          category={category}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false)
            setSearch('')
            onChanged()
            void loadGroups()
          }}
        />
      )}
    </>
  )
}
