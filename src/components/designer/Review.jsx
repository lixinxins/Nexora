import { useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Copy, X } from '@phosphor-icons/react'
import { useDialogFocus } from '../../hooks/useDialogRequest'
import { useOverlayDismiss } from '../../hooks/useOverlayDismiss'
import { useOverlayLock } from '../../stores/useOverlayStore'
import { isMysqlFamily } from '../../shared/engine-capabilities'
import { ddl } from '../../shared/table-design'
import { backend, isMock } from '@/services/backend'

function Summary({ list }) {
  return (
    <div className="nd-diff">
      {list.map(({ label, detail, risk }, i) => (
        <div key={i}>
          <strong className={risk ? 'nd-error' : ''}>{label}</strong>
          <span>{detail}</span>
        </div>
      ))}
    </div>
  )
}
export function Preview({ input, info, engine, list, problems, jump, notify }) {
  const [state, set] = useState(null)
  const [view, setView] = useState(info.source && !list.length ? 'source' : 'plan')
  const canPlan = !!list.length && !problems.length
  useEffect(() => {
    if (!canPlan) return
    let stale = false
    const timer = setTimeout(async () => {
      const result = await backend.tables.planDesign(input)
      if (!stale) set({ input, result })
    }, 180)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [input, canPlan])
  const plan = state?.input === input ? state.result : null
  const refAvailable = isMock && (isMysqlFamily(engine) || engine === 'PostgreSQL')
  let sql = ''
  if (view === 'source') sql = info.source
  else if (view === 'plan') sql = canPlan && plan?.success ? plan.sql : ''
  else if (!problems.length) {
    const result = ddl(input.draft, engine, input.databaseName, input.schemaName)
    sql = [result.create, ...result.indexes].join(';\n\n') + ';'
  }
  return (
    <div className="nd-scroll nd-preview">
      <div className="nd-line">
        <button aria-pressed={view === 'plan'} onClick={() => setView('plan')}>
          变更 SQL
        </button>
        {info.source && (
          <button aria-pressed={view === 'source'} onClick={() => setView('source')}>
            原始定义
          </button>
        )}
        {refAvailable && (
          <button aria-pressed={view === 'target'} onClick={() => setView('target')}>
            {engine} 建表参考
          </button>
        )}
        <span className="nq-spacer" />
        <button
          disabled={!sql}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(sql)
              notify('success', '已复制 SQL')
            } catch {
              notify('error', '无法访问剪贴板')
            }
          }}
        >
          <Copy />
          复制 SQL
        </button>
      </div>
      {view === 'target' && <p>目标引擎建表语句仅供参考。模拟保存使用「变更 SQL」中的 SQLite 语句。</p>}
      {view === 'plan' && (
        <>
          {canPlan && !plan && <p>正在生成执行方案…</p>}
          {!list.length && <p>{info.source ? '当前没有待提交的变更。' : '填写表名后可预览建表语句。'}</p>}
          {canPlan && plan?.success === false && <p className="nd-error">{plan.message}</p>}
          {canPlan && plan?.rebuild && <p className="nd-error">需要重建表，预计迁移 {plan.count} 条记录。</p>}
        </>
      )}
      {!!sql && <pre>{sql}</pre>}
      {problems.map((p, i) => (
        <button key={i} className="nd-error" onClick={() => jump(p.tab, p.id)}>
          {p.text} ›
        </button>
      ))}
      {!!list.length && (
        <>
          <h3>变更明细 · {list.length}</h3>
          <Summary list={list} />
        </>
      )}
    </div>
  )
}
export function Review({ request: r, finish }) {
  const [typed, type] = useState('')
  const ref = useRef(null)
  const backdrop = useRef(null)
  useOverlayLock()
  useOverlayDismiss(backdrop, () => finish(false))
  useDialogFocus(ref, () => finish(false))
  return createPortal(
    <div className="confirm-dialog-backdrop nd-overlay" ref={backdrop}>
      <div className="nx-q nx-q-dialog nd-review" role="dialog" aria-modal="true" aria-label="确认结构变更">
        <header>
          <strong>
            {r.production ? '生产环境 · ' : ''}确认{r.create ? '创建数据表' : '结构变更'}
          </strong>
          <button title="取消" onClick={() => finish(false)}>
            <X />
          </button>
        </header>
        <section>
          <strong>{r.context}</strong>
          {r.rebuild && (
            <small>原表会在数据复制后替换。{isMock && '若迁移或约束检查失败，模拟库会回滚本次变更。'}</small>
          )}
          {(r.rebuild || r.risk) && (
            <div className="nd-error">
              {r.rebuild ? '将重建表并迁移 ' + r.count + ' 条记录。' : ''}
              {r.risk ? '涉及字段、约束或名称变更，提交前请核对数据影响。' : ''}
            </div>
          )}
          <Summary list={r.list} />
          <strong>{isMock ? '模拟执行 SQL · SQLite' : '即将执行的 SQL'}</strong>
          <pre>{r.sql}</pre>
          {r.production && (
            <label>
              输入表名 {r.name} 确认
              <input value={typed} onChange={(e) => type(e.target.value)} autoComplete="off" />
            </label>
          )}
        </section>
        <footer>
          <button ref={ref} onClick={() => finish(false)}>
            返回编辑
          </button>
          <button
            className={r.risk || r.production ? 'nq-danger' : 'nq-primary'}
            disabled={r.production && typed !== r.name}
            onClick={() => finish(true)}
          >
            确认保存
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
