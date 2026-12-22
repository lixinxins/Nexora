import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CaretLeft, CaretRight, CaretDoubleLeft, CaretDoubleRight, X } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useDialogFocus } from '../../hooks/useDialogRequest'

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
})

export default function QueryHistoryDialog({ connectionId, finish }) {
  const input = useRef(null)
  const beforeId = useRef()
  const [query, setQuery] = useState({ page: 1, pageSize: 10, keyword: '' })
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const close = () => finish(null)
  useDialogFocus(input, close)
  const { page, pageSize, keyword } = query
  const pages = Math.max(1, Math.ceil((data?.total || 0) / pageSize))

  useEffect(() => {
    let active = true
    setLoading(true)
    setFailed(false)
    const timer = setTimeout(
      async () => {
        try {
          const result = await backend.queries.history(connectionId, { ...query, beforeId: beforeId.current })
          if (!active) return
          beforeId.current = result.beforeId
          const last = Math.max(1, Math.ceil(result.total / pageSize))
          if (page > last) {
            setQuery({ ...query, page: last })
            return
          }
          setData(result)
        } catch {
          if (active) setFailed(true)
        }
        if (active) setLoading(false)
      },
      keyword && page === 1 ? 220 : 0
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [connectionId, query, page, pageSize, keyword])

  const go = (page) => setQuery({ ...query, page })
  const atStart = loading || failed || page <= 1
  const atEnd = loading || failed || page >= pages
  return createPortal(
    <div className="confirm-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="nx-q-dialog nx-q nq-history" role="dialog" aria-modal="true" aria-label="执行历史">
        <header>
          <strong>执行历史</strong>
          <button type="button" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <div className="nq-history-search">
          <input
            ref={input}
            type="search"
            aria-label="搜索当前连接的执行历史"
            placeholder="搜索查询语句或数据库名称"
            value={keyword}
            onChange={(e) => setQuery({ ...query, keyword: e.target.value, page: 1 })}
          />
        </div>
        <section key={page + '/' + pageSize + '/' + keyword} aria-busy={loading}>
          {loading ? (
            <p className="nq-empty" role="status">
              正在读取执行历史…
            </p>
          ) : failed ? (
            <p className="nq-empty" role="alert">
              读取执行历史失败
              <button type="button" onClick={() => go(page)}>
                重试
              </button>
            </p>
          ) : !data?.total ? (
            <p className="nq-empty">{keyword.trim() ? '没有匹配的执行记录' : '当前连接暂无执行记录'}</p>
          ) : (
            data.items.map((h) => (
              <article key={h.id}>
                <div className="nq-history-meta">
                  <time>{dateTime.format(h.createdAt)}</time>
                  <span translate="no" title={h.databaseName || '默认库'}>
                    {h.databaseName || '默认库'}
                  </span>
                  <b data-state={h.success ? 'success' : 'failed'}>{h.success ? '成功' : '未全部成功'}</b>
                  <button type="button" onClick={() => finish(h)}>
                    在新标签打开
                  </button>
                </div>
                <pre translate="no">{h.sql}</pre>
              </article>
            ))
          )}
        </section>
        <footer>
          <span aria-live="polite">{!failed && data && '共 ' + data.total + ' 条'}</span>
          <select
            aria-label="每页条数"
            value={pageSize}
            onChange={(e) => setQuery({ ...query, pageSize: Number(e.target.value), page: 1 })}
          >
            {[10, 20, 50].map((n) => (
              <option key={n} value={n}>
                每页 {n} 条
              </option>
            ))}
          </select>
          <nav aria-label="历史记录分页">
            <button type="button" title="首页" aria-label="首页" disabled={atStart} onClick={() => go(1)}>
              <CaretDoubleLeft />
            </button>
            <button
              type="button"
              title="上一页"
              aria-label="上一页"
              disabled={atStart}
              onClick={() => go(page - 1)}
            >
              <CaretLeft />
            </button>
            <span>
              第 {page} / {pages} 页
            </span>
            <button type="button" title="下一页" aria-label="下一页" disabled={atEnd} onClick={() => go(page + 1)}>
              <CaretRight />
            </button>
            <button type="button" title="末页" aria-label="末页" disabled={atEnd} onClick={() => go(pages)}>
              <CaretDoubleRight />
            </button>
          </nav>
          <button type="button" onClick={close}>
            关闭
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
