import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/**
 * 结果区右键菜单：独立成文件，避免数据表 / 设计器仅为复用菜单
 * 而被引入整个查询结果面板依赖。
 */
export function QueryMenu({ menu, close }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!menu) return
    const outside = (e) => {
      if (!ref.current?.contains(e.target)) close()
    }
    const key = (e) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
    }
  }, [menu, close])
  if (!menu) return null
  const items = menu.items.filter(Boolean)
  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="nx-q nq-menu"
      style={{
        left: Math.max(6, Math.min(menu.x, window.innerWidth - 212)),
        top: Math.max(6, Math.min(menu.y, window.innerHeight - items.length * 33 - 20))
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map(([title, action, disabled]) => (
        <button
          role="menuitem"
          key={title}
          disabled={disabled}
          onClick={() => {
            close()
            void action()
          }}
        >
          {title}
        </button>
      ))}
    </div>,
    document.body
  )
}
