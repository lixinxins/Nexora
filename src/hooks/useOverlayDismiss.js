import { useEffect, useRef } from 'react'

// 统一弹窗关闭行为：Esc 与点击遮罩空白处。
// 仅在遮罩自身被点击时触发，避免内容区冒泡误关。
export function useOverlayDismiss(overlayRef, onDismiss, active = true) {
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  useEffect(() => {
    if (!active) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      dismiss.current()
    }
    const onDown = (event) => {
      if (!overlayRef?.current || event.target !== overlayRef.current) return
      dismiss.current()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [active, overlayRef])
}
