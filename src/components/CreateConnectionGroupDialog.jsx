import { backend } from '@/services/backend'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderOpen, X } from '@phosphor-icons/react'
export default function CreateConnectionGroupDialog({ groups, category, onClose, onCreated }) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const formRef = useRef(null)
  const nameRef = useRef(null)
  useEffect(() => {
    const previousFocus = document.activeElement
    nameRef.current?.focus()
    return () => {
      previousFocus?.focus()
    }
  }, [])
  const submit = async (event) => {
    event.preventDefault()
    if (saving) return
    const normalized = name.trim()
    if (!normalized) {
      setError('请输入分组名称')
      return
    }
    if (groups.some((group) => group.name === normalized)) {
      setError('分组名称已存在')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await backend.connections.createGroup(normalized, category)
      if (!result.success) {
        setError(result.message)
        return
      }
      onCreated(category)
    } catch (error) {
      setError(error instanceof Error ? error.message : '保存分组失败')
    } finally {
      setSaving(false)
    }
  }
  return createPortal(
    <div
      className="dialog-backdrop group-create-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          if (!saving) onClose()
        }
        if (event.key === 'Tab') {
          const controls = formRef.current?.querySelectorAll(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled)'
          )
          if (!controls?.length) {
            event.preventDefault()
            return
          }
          const first = controls[0],
            last = controls[controls.length - 1]
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
          }
        }
      }}
    >
      <form
        ref={formRef}
        className="connection-group-dialog group-manager group-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-create-title"
        onSubmit={(event) => void submit(event)}
      >
        <header>
          <span>
            <FolderOpen weight="fill" />
          </span>
          <div>
            <h2 id="group-create-title">新增分组</h2>
          </div>
          <button type="button" disabled={saving} aria-label="关闭" onClick={onClose}>
            <X />
          </button>
        </header>
        <div className="group-manager-body">
          <div className="group-manager-fields">
            <label>
              分组名称
              <input
                ref={nameRef}
                maxLength={30}
                disabled={saving}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setError('')
                }}
                placeholder="最多输入 30 个字符"
              />
            </label>
            <label>
              分组类型
              <input readOnly value={category === 'ssh' ? '远程连接' : '数据库连接'} />
            </label>
          </div>
          {error && (
            <div className="group-manager-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <footer>
          <button type="button" className="cancel-button" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="save-button" disabled={saving || !name.trim()}>
            {saving ? '正在创建…' : '创建分组'}
          </button>
        </footer>
      </form>
    </div>,
    document.body
  )
}
