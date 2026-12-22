import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocus, useDialogRequest } from '../hooks/useDialogRequest'
import { PencilSimple, X } from '@phosphor-icons/react'
// ── Dialog ─────────────────────────────────────────────────
function InputDialog({ request, onFinish }) {
  const [value, setValue] = useState(request.defaultValue ?? '')
  const inputRef = useRef(null)
  const validation = request.validate?.(value.trim())
  const Icon = request.icon ?? PencilSimple
  useDialogFocus(inputRef, () => onFinish(null))
  return (
    <div className="confirm-dialog-backdrop" role="presentation" onMouseDown={() => onFinish(null)}>
      <section
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="input-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="confirm-dialog-close" aria-label="关闭" onClick={() => onFinish(null)}>
          <X />
        </button>
        <div
          className="confirm-dialog-icon"
          style={{ color: 'var(--primary)', background: 'var(--primary-surface)' }}
        >
          <Icon weight="fill" />
        </div>
        <div className="confirm-dialog-copy">
          <h2 id="input-dialog-title">{request.title}</h2>
          {request.message && <p className="confirm-dialog-message">{request.message}</p>}
        </div>
        <div className="input-dialog-field-wrap">
          <input
            ref={inputRef}
            type="text"
            value={value}
            maxLength={request.maxLength}
            aria-invalid={!!validation}
            aria-describedby={validation ? 'input-dialog-validation' : undefined}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (value.trim() && !validation) onFinish(value.trim())
              }
            }}
            placeholder={request.placeholder}
            className="input-dialog-field"
          />
          {validation && (
            <p id="input-dialog-validation" role="alert" className="save-query-dialog-error visible">
              {validation}
            </p>
          )}
        </div>
        <footer className="confirm-dialog-actions">
          <button type="button" className="confirm-dialog-cancel" onClick={() => onFinish(null)}>
            取消
          </button>
          <button
            type="button"
            className="confirm-dialog-primary"
            disabled={!value.trim() || !!validation}
            onClick={() => onFinish(value.trim())}
          >
            {request.confirmLabel ?? '确认'}
          </button>
        </footer>
      </section>
    </div>
  )
}
// ── Hook ───────────────────────────────────────────────────
export function useInputDialog() {
  const { request, ask, finish } = useDialogRequest(null)
  return {
    showInputDialog: ask,
    inputDialog: request ? createPortal(<InputDialog request={request} onFinish={finish} />, document.body) : null
  }
}
