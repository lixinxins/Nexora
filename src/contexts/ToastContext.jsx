import { getPreference } from '../stores/usePreferences'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle, WarningCircle, X, Info, XCircle } from '@phosphor-icons/react'
const noop = () => {}
const ToastContext = createContext({ showToast: noop })
export function useToast() {
  return useContext(ToastContext)
}
// ── Hook (状态提升到 Provider 外部) ────────────────────────
let nextId = 0
export function useToastState() {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Set())
  // Provider 卸载时清理未完成的定时器，避免卸载后仍更新状态
  useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer)
      timers.current.clear()
    },
    []
  )
  const showToast = useCallback((type, message) => {
    const id = ++nextId
    setToasts((prev) => [...prev, { id, type, message }])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, getPreference('toastSeconds') * 1000)
    timers.current.add(timer)
  }, [])
  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])
  return { toasts, showToast, dismissToast }
}
// ── Container (纯渲染) ─────────────────────────────────────
const iconMap = {
  success: <CheckCircle weight="fill" />,
  error: <XCircle weight="fill" />,
  info: <Info weight="fill" />,
  warning: <WarningCircle weight="fill" />
}
export function ToastContainer({ toasts, dismiss }) {
  return (
    <div className="toast-container">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-item toast-${toast.type}`}>
          <span className="toast-icon">{iconMap[toast.type]}</span>
          <span className="toast-message">{toast.message}</span>
          <button type="button" className="toast-dismiss" onClick={() => dismiss(toast.id)}>
            <X />
          </button>
        </div>
      ))}
    </div>
  )
}
// ── Provider (用于子组件通过 useToast 访问) ─────────────────
export function ToastProvider({ children, showToast }) {
  const value = useMemo(() => ({ showToast }), [showToast])
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>
}
