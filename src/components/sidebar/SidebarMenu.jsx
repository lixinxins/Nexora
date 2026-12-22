import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CaretRight } from '@phosphor-icons/react'

function Surface({
  origin,
  items,
  onRun,
  openChild,
  closeChild,
  childId,
  submenu = false,
  className,
  keep,
  leave
}) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const panel = ref.current
    const place = () => {
      const { width, height } = panel.getBoundingClientRect()
      const rect = origin.anchor?.getBoundingClientRect()
      const x = rect ? (rect.right + width + 8 > window.innerWidth ? rect.left - width : rect.right) : origin.x
      const y = rect ? rect.top - 6 : origin.y
      const zoom = Number(document.documentElement.style.zoom) || 1
      panel.style.left = Math.max(8, Math.min(x, window.innerWidth - width - 8)) / zoom + 'px'
      panel.style.top = Math.max(8, Math.min(y, window.innerHeight - height - 8)) / zoom + 'px'
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [origin, items])
  useLayoutEffect(() => {
    const panel = ref.current
    const previous = document.activeElement
    if (!submenu || origin.keyboard) panel.querySelector('button:enabled')?.focus({ preventScroll: true })
    return () => {
      if (panel.contains(document.activeElement) && previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [origin, submenu])
  function handleKey(event) {
    const key = event.key
    if (submenu && (key === 'Escape' || key === 'ArrowLeft')) {
      event.preventDefault()
      event.stopPropagation()
      closeChild()
      origin.anchor.focus({ preventScroll: true })
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'].includes(key)) return
    event.stopPropagation()
    event.preventDefault()
    const buttons = [...ref.current.querySelectorAll('button:enabled')]
    if (!buttons.length) return
    if (!submenu) closeChild()
    const index = buttons.indexOf(document.activeElement)
    const delta = key === 'ArrowUp' || (key === 'Tab' && event.shiftKey) ? -1 : 1
    const next =
      key === 'Home' ? 0 : key === 'End' ? buttons.length - 1 : (index + delta + buttons.length) % buttons.length
    buttons[next].focus()
  }
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={submenu ? origin.item.label : '快捷菜单'}
      className={
        'connection-context-menu sidebar-popup-menu ' + className + (submenu ? ' sidebar-popup-submenu' : '')
      }
      onMouseEnter={keep}
      onMouseLeave={leave}
      onScroll={submenu ? undefined : closeChild}
      onKeyDown={handleKey}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) =>
        item.label === '__separator__' ? (
          <span key={item.id} className="context-menu-divider" role="separator" />
        ) : (
          <button
            type="button"
            key={item.id}
            role="menuitem"
            disabled={!!item.reason}
            title={item.reason || item.label}
            className={item.danger ? 'danger' : undefined}
            aria-haspopup={item.children ? 'menu' : undefined}
            aria-expanded={item.children ? item.id === childId : undefined}
            onMouseEnter={(event) => {
              if (submenu) return
              if (item.children) openChild(item, event.currentTarget, false)
              else closeChild()
            }}
            onKeyDown={(event) => {
              if (item.children && event.key === 'ArrowRight') {
                event.preventDefault()
                openChild(item, event.currentTarget, true)
              }
            }}
            onClick={(event) => (item.children ? openChild(item, event.currentTarget, true) : onRun(item))}
          >
            {item.icon && <item.icon />}
            {item.color && <i className="menu-color" style={{ background: item.color }} />}
            <span className="context-menu-label">{item.label}</span>
            {item.children && <CaretRight className="context-submenu-caret" />}
          </button>
        )
      )}
    </div>
  )
}

export default function SidebarMenu({ menu, commands, onRun, className = '' }) {
  const [child, setChild] = useState(null)
  const timer = useRef(null)
  const keep = () => clearTimeout(timer.current)
  const closeChild = () => {
    keep()
    setChild(null)
  }
  const leave = () => {
    keep()
    timer.current = setTimeout(closeChild, 180)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  const openChild = (item, anchor, keyboard) => {
    keep()
    setChild({ item, anchor, keyboard })
  }
  const props = { onRun, className, keep, leave, closeChild }
  return createPortal(
    <>
      <Surface {...props} origin={menu} items={commands} childId={child?.item.id} openChild={openChild} />
      {child && <Surface {...props} submenu origin={child} items={child.item.children(menu)} />}
    </>,
    document.body
  )
}
