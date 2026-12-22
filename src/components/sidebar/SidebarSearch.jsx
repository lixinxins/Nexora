import { useEffect, useRef, useState } from 'react'
import { ClockCounterClockwise, MagnifyingGlass, X } from '@phosphor-icons/react'
import { useSidebarStore } from '../../stores/useSidebarStore'
import { LS_KEYS } from '../../utils/localStorage-keys'
export default function SidebarSearch({ section }) {
  const placeholder = { database: '搜索连接或对象', ssh: '搜索远程连接', doc: '搜索文档' }[section]
  const historyKey = LS_KEYS.SIDEBAR_SEARCH_HISTORY + '.' + section
  const search = useSidebarStore((state) => state.search)
  const setSearch = useSidebarStore((state) => state.actions.setSearch)
  const [draft, setDraft] = useState(search)
  const [focused, setFocused] = useState(false)
  const input = useRef(null)
  const [history, setHistory] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(historyKey) || '[]')
      return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string').slice(0, 5) : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    setDraft(search)
  }, [search])
  useEffect(() => {
    if (draft === search) return
    const timer = window.setTimeout(() => setSearch(draft), 150)
    return () => window.clearTimeout(timer)
  }, [draft, search, setSearch])
  useEffect(() => {
    localStorage.setItem(historyKey, JSON.stringify(history))
  }, [history, historyKey])
  const remember = () => {
    const value = draft.trim()
    if (value) setHistory((items) => [value, ...items.filter((item) => item !== value)].slice(0, 5))
  }
  const clear = () => {
    setDraft('')
    setSearch('')
  }
  return (
    <div className="sidebar-search-container">
      <div className="connection-search">
        <MagnifyingGlass aria-hidden="true" />
        <input
          ref={input}
          value={draft}
          aria-label={placeholder}
          placeholder={placeholder}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            remember()
          }}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              clear()
              input.current?.blur()
            }
            if (event.key === 'Enter') {
              setSearch(draft)
              remember()
              setFocused(false)
            }
          }}
        />
        {draft && (
          <button
            type="button"
            title="清除筛选"
            aria-label="清除筛选"
            onMouseDown={(event) => event.preventDefault()}
            onClick={clear}
          >
            <X />
          </button>
        )}
      </div>
      {focused && history.length > 0 && (
        <div className="sidebar-search-history" aria-label="最近搜索">
          <small>最近搜索</small>
          {history.map((item) => (
            <div key={item}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setDraft(item)
                  setSearch(item)
                  setFocused(false)
                }}
              >
                <ClockCounterClockwise />
                <span>{item}</span>
              </button>
              <button
                type="button"
                title={`删除搜索记录 ${item}`}
                aria-label={`删除搜索记录 ${item}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setHistory((items) => items.filter((value) => value !== item))}
              >
                <X />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
