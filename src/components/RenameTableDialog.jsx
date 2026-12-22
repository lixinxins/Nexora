import { tableNameError } from '@/shared/table-name'
import { useEffect, useRef } from 'react'
import { PencilSimple, X } from '@phosphor-icons/react'
function RenameTableDialog({ engine, databaseName, currentName, name, saving, error, onNameChange, onCancel, onSave }) {
  const inputRef = useRef(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !saving) onCancel()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onCancel, saving])
  const problem = tableNameError(engine, name)
  const message = problem || error
  const canSave = !problem && name !== currentName
  return (
    <div className="save-query-backdrop" onMouseDown={() => !saving && onCancel()}>
      <section
        className="save-query-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-table-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <span className="save-query-dialog-icon">
            <PencilSimple weight="fill" />
          </span>
          <div>
            <h2 id="rename-table-title">编辑表名称</h2>
            <p>
              数据库“{databaseName}” · 当前名称“{currentName}”
            </p>
          </div>
          <button type="button" aria-label="关闭" disabled={saving} onClick={onCancel}>
            <X />
          </button>
        </header>
        <div className="save-query-dialog-body">
          <label>
            新表名称
            <input
              ref={inputRef}
              value={name}
              aria-invalid={!!message}
              spellCheck={false}
              autoCapitalize="off"
              placeholder="请输入新表名称"
              onChange={(event) => onNameChange(event.target.value)}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === 'Enter' && canSave && !saving) onSave()
              }}
            />
          </label>
          <p className={message ? 'save-query-dialog-error visible' : 'save-query-dialog-error'}>
            {message || '支持中文、数字、空格和特殊符号，无需手动添加引号。'}
          </p>
        </div>
        <footer>
          <button type="button" className="save-query-cancel" disabled={saving} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="save-query-submit" disabled={saving || !canSave} onClick={onSave}>
            <PencilSimple />
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
      </section>
    </div>
  )
}
export default RenameTableDialog
