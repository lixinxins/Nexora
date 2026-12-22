import { useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { CaretUp, CaretDown, X, PushPin, ArrowsOutSimple, ArrowsInSimple, DotsThree } from '@phosphor-icons/react'
import { useToast } from '../../contexts/ToastContext'
import { statusText } from './hooks/useQueryExecution'
import { uniqueColumns, tsv, valueText } from './utils/result-data'
import QueryGrid from './QueryGrid'
import { QueryMenu } from './QueryMenu'

function Overview({ q, ask, copy, context }) {
  const [errors, setErrors] = useState(false)
  const { result } = q
  const details = q.selected === 'message'
  const items = result.statementResults
  const list = errors ? items.filter((s) => s.error) : items
  const retry = (s, rest) => {
    const text = rest
      ? items
          .slice(s.index - 1)
          .map((p) => p.sql)
          .join(';\n')
      : s.sql
    void q.run({ text, from: rest ? -1 : s.from, context, replay: true })
  }
  return (
    <div className="nq-log">
      <div className="nq-summary">
        <strong data-state={result.status}>{statusText[result.status]}</strong>
        <span>共 {items.length} 条</span>
        <span>成功 {result.successCount}</span>
        <span>异常 {result.errorCount}</span>
        <span>未执行 {items.filter((p) => p.status === 'skipped').length}</span>
        <span>
          {new Date(result.startTime).toLocaleTimeString()} · {result.durationMs} ms
        </span>
        <label>
          <input type="checkbox" checked={errors} onChange={(e) => setErrors(e.target.checked)} />
          仅异常
        </label>
      </div>
      {!result.success && (!result.errorCount || result.status === 'rolledback') && (
        <div className="nq-error">{result.message}</div>
      )}
      {!list.length && <p>没有符合条件的记录</p>}
      {list.map((s) => {
        const key = result.jobId + '/' + s.index
        const set = q.sets.find((r) => r.key === key)
        const canRun =
          !q.busy &&
          !q.pending &&
          (s.database === result.currentDatabase ||
            (s.status === 'skipped' &&
              !items.slice(0, s.index - 1).some((x) => x.kind === 'USE' && !x.success))) &&
          !s.plan
        return (
          <article key={s.index}>
            <div className="nq-log-row">
              <strong>#{s.index}</strong>
              <b data-state={s.status}>{statusText[s.status]}</b>
              <button className="nq-sql" title={s.sql} onClick={() => q.locate(s)}>
                {s.sql}
              </button>
              {s.returned != null && (
                <button disabled={!set} onClick={() => q.select(key)}>
                  返回 {set?.rows.length ?? s.returned}
                  {(set?.truncated ?? s.truncated) ? '+' : ''} 行
                </button>
              )}
              {s.affectedRows != null && <span>影响 {s.affectedRows} 行</span>}
              {s.insertId != null && <span>新增 ID {s.insertId}</span>}
              <span>{s.durationMs != null ? s.durationMs + ' ms' : '—'}</span>
              <button onClick={() => copy(s.sql)}>复制</button>
              <button disabled={!canRun} title="仅重跑此条语句" onClick={() => retry(s, false)}>
                重跑
              </button>
              {s.index < items.length && (
                <button disabled={!canRun} title="从本条起执行后续所有语句" onClick={() => retry(s, true)}>
                  从此执行
                </button>
              )}
            </div>
            {details && (
              <>
                <pre>{s.sql}</pre>
                <p>{s.message}</p>
              </>
            )}
            {s.error && (
              <div className="nq-error">
                <b>{s.error.title}</b>
                {s.error.line && ' · 第 ' + s.error.line + ' 行'} · {s.error.message}
                <p>{s.error.hint}</p>
                <button onClick={() => q.locate(s)}>定位语句</button>
                <button onClick={() => copy(s.sql + '\n' + s.message)}>复制错误</button>
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}

function compareRows(a, b) {
  const lines = []
  const n = Math.max(a.rows.length, b.rows.length)
  const m = Math.max(a.columns.length, b.columns.length)
  for (let i = 0; i < n && lines.length < 200; i++) {
    for (let j = 0; j < m && lines.length < 200; j++) {
      const left = a.rows[i]?.[j],
        right = b.rows[i]?.[j]
      if (typeof left === typeof right && valueText(left) === valueText(right)) continue
      lines.push(
        '第 ' +
          (i + 1) +
          ' 行 · ' +
          (a.columns[j] || b.columns[j]) +
          '    ' +
          (left === undefined ? '缺失' : valueText(left)) +
          ' → ' +
          (right === undefined ? '缺失' : valueText(right))
      )
    }
  }
  return [a.columns.join(' | '), b.columns.join(' | '), '', lines.join('\n') || '已加载的数据一致'].join('\n')
}

export default function ResultPanel({ q, ask, context, handleResizeMouseDown }) {
  const [menu, setMenu] = useState(null)
  const { showToast } = useToast()
  const { selected, selectedSet, sets, panel, busy, pending } = q
  useEffect(() => setMenu(null), [selected, busy, panel])
  if (!q.result || panel === 'hidden') return null
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text)
      showToast('success', '已复制')
    } catch {
      showToast('error', '复制失败，请检查剪贴板权限')
    }
  }
  function openMenu(e, s) {
    e.preventDefault()
    if (busy || pending) return
    const others = sets.filter((p) => s.key !== p.key)
    const keys = (list) => list.map((p) => p.key)
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        [s.pinned ? '取消固定' : '固定结果', () => q.update(s.key, { pinned: !s.pinned })],
        [
          '重命名',
          async () => {
            const label = await ask({ type: 'rename', title: '重命名结果', initial: s.label })
            if (label) q.update(s.key, { label })
          }
        ],
        ['查看原始 SQL', () => ask({ type: 'view', title: s.label, context: s.database, value: s.sql })],
        ['复制已加载数据', () => copy(tsv([s.columns, ...s.rows]))],
        [
          '导出已加载数据',
          () =>
            ask({
              type: 'export',
              title: '导出已加载数据',
              initial: s.label,
              columns: uniqueColumns(s.columns),
              rows: s.rows,
              table: s.editable?.table
            })
        ],
        [
          '重新执行',
          () => q.run({ text: s.sql, from: s.from, plan: s.plan, context, replay: true }),
          s.database !== q.result.currentDatabase
        ],
        ...others.map((other, i) => [
          '对比 · ' + (i + 1) + ' ' + other.label,
          () =>
            ask({
              type: 'view',
              title: s.label + ' → ' + other.label,
              context: '按已加载行列位置比较，最多展示 200 处差异',
              value: compareRows(s, other)
            })
        ]),
        ['关闭结果', () => q.closeResults([s.key])],
        ['关闭其他未固定结果', () => q.closeResults(keys(others.filter((r) => !r.pinned)))],
        ['关闭全部未固定结果', () => q.closeResults(keys(sets.filter((r) => !r.pinned)))]
      ]
    })
  }
  const choose = (key) => {
    if (!pending) {
      q.select(key)
      if (panel === 'collapsed') q.setPanel('open')
    }
  }
  return (
    <>
      {panel === 'open' && (
        <div className="query-resize-handle" onMouseDown={handleResizeMouseDown}>
          <div className="query-resize-grip" />
        </div>
      )}
      <section className={'nx-q nq-result ' + panel}>
        <div className="nq-tabs">
          <nav>
            {['overview', 'message'].map((key) => (
              <button key={key} disabled={pending} aria-pressed={selected === key} onClick={() => choose(key)}>
                {key === 'overview' ? '执行概览' : '消息'}
              </button>
            ))}
            {sets.map((r) => (
              <button
                key={r.key}
                title={r.sql}
                disabled={pending && r.key !== selected}
                aria-pressed={selected === r.key}
                onContextMenu={(e) => openMenu(e, r)}
                onClick={() => choose(r.key)}
              >
                {r.pinned && <PushPin weight="fill" />}
                {r.label}{' '}
                <small>
                  {r.rows.length}
                  {r.truncated ? '+' : ''}
                </small>
              </button>
            ))}
          </nav>
          {selectedSet && (
            <button title="结果菜单" disabled={busy || pending} onClick={(e) => openMenu(e, selectedSet)}>
              <DotsThree weight="bold" />
            </button>
          )}
          <button title="最大化 / 还原" onClick={() => q.setPanel(panel === 'max' ? 'open' : 'max')}>
            {panel === 'max' ? <ArrowsInSimple /> : <ArrowsOutSimple />}
          </button>
          <button title="收起 / 展开" onClick={() => q.setPanel(panel === 'collapsed' ? 'open' : 'collapsed')}>
            {panel === 'collapsed' ? <CaretUp /> : <CaretDown />}
          </button>
          <button
            disabled={pending || busy}
            title="隐藏结果，点击状态栏重新打开"
            onClick={() => q.setPanel('hidden')}
          >
            <X />
          </button>
        </div>
        {selectedSet ? (
          <QueryGrid
            key={selectedSet.revision || selectedSet.key}
            item={selectedSet}
            q={q}
            copy={copy}
            ask={ask}
            context={context}
            setMenu={setMenu}
          />
        ) : (
          <Overview key={q.result.jobId} q={q} ask={ask} copy={copy} context={context} />
        )}
        <QueryMenu menu={menu} close={() => setMenu(null)} />
      </section>
    </>
  )
}
