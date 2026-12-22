import { useId, useLayoutEffect, useRef, useState } from 'react'
import { CaretDown, Check, MagnifyingGlass } from '@phosphor-icons/react'
import { createPortal } from 'react-dom'

export default function SearchableSelect({
  value,
  options,
  placeholder,
  disabled,
  onChange,
  label,
  portal = false,
  menuWidth
}) {
  const rootRef = useRef(null)
  const listRef = useRef(null)
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({})
  const [search, setSearch] = useState('')
  const [highlight, setHighlight] = useState(0)
  const selected = options.find((option) => option.value === value)
  const query = search.trim().toLowerCase()
  const filtered = query
    ? options.filter((option) => (option.label + ' ' + (option.keywords ?? '')).toLowerCase().includes(query))
    : options
  const active = Math.max(0, Math.min(highlight, filtered.length - 1))

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!open || !root) return
    if (disabled) {
      setOpen(false)
      return
    }
    const viewport = portal ? null : root.closest('.nx-toolbox-view')
    const place = () => {
      const rect = root.getBoundingClientRect()
      if (portal && (!rect.width || !rect.height)) {
        setOpen(false)
        return
      }
      const bounds = viewport?.getBoundingClientRect()
      // DOMRect 使用视口像素，浮层的样式值还会经过根元素的缩放。
      const zoom = Number(document.documentElement.style.zoom) || 1
      const below = ((bounds?.bottom ?? window.innerHeight) - rect.bottom) / zoom - 12
      const above = (rect.top - (bounds?.top ?? 0)) / zoom - 12
      const upward = below < 240 && above > below
      const maxHeight = Math.max(48, Math.min(240, upward ? above : below))
      if (!portal) {
        setPosition({ upward, maxHeight })
        return
      }

      // 以窗口为坐标系，避开字段表格及其外层滚动容器的裁切。
      const width = Math.min(Math.max(rect.width / zoom, menuWidth ?? 0), window.innerWidth / zoom - 16)
      const left = Math.max(8, Math.min(rect.left / zoom, window.innerWidth / zoom - width - 8))
      setPosition({
        upward,
        maxHeight,
        floating: {
          width,
          left,
          top: upward ? 'auto' : rect.bottom / zoom + 6,
          bottom: upward ? (window.innerHeight - rect.top) / zoom + 6 : 'auto'
        }
      })
    }
    const close = (event) => {
      if (!root.contains(event.target) && !listRef.current?.contains(event.target)) setOpen(false)
    }
    const onScroll = (event) => {
      if (event.target.contains?.(root)) place()
    }
    place()
    let resize, visibility
    if (portal) {
      window.addEventListener('scroll', onScroll, true)
      resize = new ResizeObserver(place)
      resize.observe(root)
      const grid = root.closest('.table-grid-scroll')
      if (grid) resize.observe(grid)
      visibility = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) setOpen(false)
      })
      visibility.observe(root)
    } else {
      viewport?.addEventListener('scroll', place)
    }
    window.addEventListener('resize', place)
    window.addEventListener('pointerdown', close)
    return () => {
      resize?.disconnect()
      visibility?.disconnect()
      window.removeEventListener('scroll', onScroll, true)
      viewport?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
      window.removeEventListener('pointerdown', close)
    }
  }, [open, disabled, portal, menuWidth])
  useLayoutEffect(() => {
    if (!open) return
    const list = listRef.current
    const option = list?.children[active]
    if (!option) return
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
  }, [active, open, search, position.maxHeight])

  function showOptions() {
    if (disabled || open) return
    setSearch('')
    setHighlight(Math.max(0, options.indexOf(selected)))
    setOpen(true)
  }
  function choose(option) {
    onChange(option.value)
    setOpen(false)
  }
  function onKeyDown(event) {
    if (event.isComposing || event.nativeEvent.isComposing) return
    if (!open && ['Enter', 'ArrowDown', 'ArrowUp', ' '].includes(event.key)) {
      event.preventDefault()
      showOptions()
      return
    }
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (filtered[active]) choose(filtered[active])
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length)
        setHighlight((active + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length)
    }
  }
  const menu = open && (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={label ?? placeholder}
      style={{ maxHeight: position.maxHeight, ...position.floating }}
      className={'searchable-options' + (portal ? ' floating' : '') + (position.upward ? ' upward' : '')}
      onMouseDown={(event) => event.preventDefault()}
    >
      {filtered.length ? (
        filtered.map((option, index) => (
          <button
            type="button"
            role="option"
            id={listId + '-' + index}
            aria-selected={option.value === value}
            tabIndex={-1}
            className={option.value === value ? 'selected' : ''}
            data-active={index === active || undefined}
            key={option.value}
            title={option.label}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              choose(option)
            }}
          >
            <span>{option.label}</span>
            {option.value === value && <Check />}
          </button>
        ))
      ) : (
        <div className="searchable-empty">没有匹配项</div>
      )}
    </div>
  )
  return (
    <div className={'searchable-select' + (open ? ' open' : '') + (disabled ? ' disabled' : '')} ref={rootRef}>
      <div className="searchable-select-input">
        {open && <MagnifyingGlass className="select-search-icon" />}
        <input
          role="combobox"
          aria-label={label ?? placeholder}
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && filtered.length ? listId + '-' + active : undefined}
          disabled={disabled}
          value={open ? search : (selected?.label ?? '')}
          placeholder={placeholder}
          title={!open ? selected?.label : undefined}
          readOnly={!open}
          onClick={showOptions}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setSearch(event.target.value)
            setHighlight(0)
          }}
        />
        <CaretDown className="select-caret" />
      </div>
      {portal && menu ? createPortal(menu, document.body) : menu}
    </div>
  )
}
