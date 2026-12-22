import { useEffect } from 'react'
/**
 * Automatically binds click, blur, and escape key listeners to close a menu when it's open.
 * @param isOpen Whether the menu is currently open
 * @param close The callback to close the menu
 */
export function useGlobalCloseMenu(isOpen, close, selector = '.sidebar-popup-menu') {
  useEffect(() => {
    if (!isOpen) return
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') close()
    }
    const outside = (event) => {
      if (!event.target.closest(selector)) close()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('click', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('click', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [isOpen, close, selector])
}
