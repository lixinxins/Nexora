import { useCallback, useEffect, useRef, useState } from 'react'

// Resolve pending requests outside React state updaters, including on unmount.
export function useDialogRequest(cancelValue) {
  const [request, setRequest] = useState(null)
  const pending = useRef(null)
  const ask = useCallback(
    (options) =>
      new Promise((resolve) => {
        pending.current?.(cancelValue)
        pending.current = resolve
        setRequest(options)
      }),
    [cancelValue]
  )
  const finish = useCallback((value) => {
    const resolve = pending.current
    pending.current = null
    setRequest(null)
    resolve?.(value)
  }, [])
  useEffect(
    () => () => {
      pending.current?.(cancelValue)
      pending.current = null
    },
    [cancelValue]
  )
  return { request, ask, finish }
}

export function useDialogFocus(initialRef, onCancel) {
  const cancel = useRef(onCancel)
  cancel.current = onCancel
  useEffect(() => {
    const previous = document.activeElement
    const initial = initialRef.current
    const panel = initial?.closest('[aria-modal="true"]')
    if (!panel) return
    initial.focus({ preventScroll: true })
    initial.select?.()
    const onKey = (event) => {
      if (event.isComposing || !panel.contains(event.target)) return
      if (event.key === 'Escape') {
        if (event.target.matches('[role="combobox"][aria-expanded="true"]')) return
        event.preventDefault()
        event.stopImmediatePropagation()
        cancel.current()
      } else if (event.key === 'Tab') {
        const controls = panel.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled')
        const first = controls[0],
          last = controls[controls.length - 1]
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first)?.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (
        previous?.isConnected &&
        (document.activeElement === document.body || panel.contains(document.activeElement))
      )
        previous.focus({ preventScroll: true })
    }
  }, [initialRef])
}
