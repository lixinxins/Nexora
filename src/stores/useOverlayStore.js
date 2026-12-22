import { useEffect } from 'react'
import { create } from 'zustand'

// 浮层登记表：全局快捷键据此判断是否被弹窗占用，
// 不再逐次遍历 DOM，避免残留节点导致快捷键永久失效。
const locks = new Set()
let seq = 0

export const useOverlayStore = create((set) => ({
  size: 0,
  add(id) {
    locks.add(id)
    set({ size: locks.size })
  },
  remove(id) {
    locks.delete(id)
    set({ size: locks.size })
  }
}))

// 弹窗挂载期间登记，卸载时自动释放
export function useOverlayLock(active = true) {
  useEffect(() => {
    if (!active) return undefined
    const id = ++seq
    useOverlayStore.getState().add(id)
    return () => useOverlayStore.getState().remove(id)
  }, [active])
}

let checkedAt = 0
let checkedValue = false

// 未登记弹窗的兜底检测，结果做短缓存，避免每次按键都查询整个文档
function hasVisibleModal() {
  const now = performance.now()
  if (now - checkedAt < 120) return checkedValue
  checkedAt = now
  const el = document.querySelector('[aria-modal="true"], dialog[open]')
  checkedValue = !!el && el.getClientRects().length > 0
  return checkedValue
}

export function hasOpenOverlay() {
  return locks.size > 0 || hasVisibleModal()
}
