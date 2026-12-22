import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocus, useDialogRequest } from '../hooks/useDialogRequest'
import { useOverlayLock } from '../stores/useOverlayStore'
import { CheckCircle, WarningCircle, Info, X } from '@phosphor-icons/react'
function ConfirmDialog({ request, onFinish }) {
  const cancelButtonRef = useRef(null)
  useOverlayLock()
  useDialogFocus(cancelButtonRef, () => onFinish(false))
  return (
    <div className="confirm-dialog-backdrop" role="presentation" onMouseDown={() => onFinish(false)}>
      <section
        className="confirm-dialog"
        data-status={request.status}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={
          request.detail ? 'confirm-dialog-message confirm-dialog-description' : 'confirm-dialog-message'
        }
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="confirm-dialog-close"
          aria-label="关闭确认窗口"
          onClick={() => onFinish(false)}
        >
          <X />
        </button>
        <div className="confirm-dialog-icon">
          {request.status === 'success' ? (
            <CheckCircle weight="fill" />
          ) : request.informational && request.status !== 'error' ? (
            <Info weight="fill" style={{ color: 'var(--primary)' }} />
          ) : (
            <WarningCircle weight="fill" />
          )}
        </div>
        <div className="confirm-dialog-copy">
          <h2 id="confirm-dialog-title">{request.title}</h2>
          <p id="confirm-dialog-message" className="confirm-dialog-message">
            {request.message}
          </p>
          {request.detail && (
            <p id="confirm-dialog-description" className="confirm-dialog-detail">
              {request.detail}
            </p>
          )}
        </div>
        <footer className="confirm-dialog-actions">
          {!request.informational && (
            <button
              type="button"
              ref={cancelButtonRef}
              className="confirm-dialog-cancel"
              onClick={() => onFinish(false)}
            >
              取消
            </button>
          )}
          <button
            ref={request.informational ? cancelButtonRef : null}
            type="button"
            className={
              request.informational
                ? request.status
                  ? 'confirm-dialog-primary'
                  : 'confirm-dialog-cancel'
                : 'confirm-dialog-danger'
            }
            onClick={() => onFinish(true)}
          >
            {request.confirmLabel ?? '确认删除'}
          </button>
        </footer>
      </section>
    </div>
  )
}
export function useConfirmDialog() {
  const { request, ask, finish } = useDialogRequest(false)
  return {
    confirm: ask,
    confirmDialog: request
      ? createPortal(<ConfirmDialog request={request} onFinish={finish} />, document.body)
      : null
  }
}
