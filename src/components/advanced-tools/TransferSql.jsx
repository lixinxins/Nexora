import { useState } from 'react'
import { ArrowRight, Play, ArrowCounterClockwise } from '@phosphor-icons/react'
import { locationName } from './jobs'

export default function TransferSql({ job, steps, pair }) {
  const { live } = job
  const statement = live?.statement ?? job.last?.statement
  const step = steps[statement?.tableIndex - 1]
  const current = live && statement && statement.tableIndex === live.tableIndex &&
    live.currentSql === statement.sql && live.sqlPhase !== 'table'
  const title = current ? '当前 SQL' : statement ? '最近执行的 SQL' : '执行 SQL'
  return (
    <div className="wb-transfer-sql">
      <SqlStatement key={live?.decisionId || 'running'} job={job} pair={pair} step={step} statement={statement} title={title} />
    </div>
  )
}

function SqlStatement({ job, pair, step, statement, title }) {
  const live = job.live || {}
  const side = statement?.side
  const source = side === 'source'
  const db = pair[side]
  const endpoint = db && locationName({ ...db, tableName: step?.[side]?.tableName })
  const editing = live.sqlPhase === 'edit'
  const done = live.sqlPhase === 'done'
  const correcting = live.sqlPhase === 'value'
  const conflict = live.sqlPhase === 'conflict'
  const [value, setValue] = useState(live.value || '')
  const [busy, setBusy] = useState(false)
  const [literal, setLiteral] = useState(!!live.literal)
  const [params, setParams] = useState(live.literal ? live.originalSql : live.currentSql)
  const [values, setValues] = useState(live.literal ? live.currentSql : live.literalSql)
  const draft = literal ? values : params
  const setDraft = literal ? setValues : setParams
  const original = literal ? live.literalSql : live.originalSql
  const disabled = busy || live.status === 'cancelling'
  const decide = async (action) => {
    if (disabled) return
    setBusy(true)
    const sent = await job.decide(action, action === 'runSql' ? { sql: draft, literal } : action === 'correct' ? { value } : undefined)
    if (!sent) setBusy(false)
  }
  return (
    <>
      <div className="wb-line">
        <strong>{editing ? '修正当前 SQL' : done ? 'SQL 已执行成功' : title}</strong>
        {db && <small>{source ? '源库读取' : '目标库执行'} · {db.engine} · {endpoint}</small>}
        {db?.environment === 'production' && <strong data-tone="danger">生产环境</strong>}
        {editing && live.literalSql && (
          <div className="wb-line wb-end">
            <button type="button" disabled={disabled} aria-pressed={!literal} onClick={() => setLiteral(false)}>保留参数</button>
            <button type="button" disabled={disabled} aria-pressed={literal} onClick={() => setLiteral(true)}>带值编辑</button>
          </div>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            aria-label="修正当前 SQL"
            spellCheck={false}
            disabled={disabled}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="wb-muted">
            {source ? '仅执行一条只读 SELECT。请保留原列名和顺序。'
              : literal ? '请核对本批数据，保持写入行数不变。'
              : live.originalSql?.startsWith('INSERT INTO ') && live.originalSql?.includes(' VALUES ')
                ? '将绑定当前批次的数据，请保留参数的数量和顺序。'
                : '仅修改当前语句，请保留操作类型及目标对象。'}
            {live.persistent ? ' 此建表语句成功后立即生效。' : ' 成功后将等待你继续。'}
          </div>
          <div className="wb-line">
            <button type="button" className="wb-primary" disabled={disabled || !draft?.trim()} onClick={() => decide('runSql')}>
              <Play /> 执行这条 SQL
            </button>
            <button type="button" disabled={disabled || draft === original} onClick={() => setDraft(original)}>
              <ArrowCounterClockwise /> 恢复原语句
            </button>
            <button type="button" className="wb-end" disabled={disabled} onClick={() => decide('reconfigure')}>修改配置后继续</button>
            <button type="button" disabled={disabled} onClick={() => decide('skip')}>跳过当前表</button>
          </div>
        </>
      ) : (
        <pre tabIndex={0} aria-label={title}>{statement?.sql || (job.last ? '本次没有执行 SQL' : '等待执行第一条 SQL…')}</pre>
      )}
      {correcting && <>
        <strong>修正当前字段</strong>
        <textarea aria-label="修正当前字段" spellCheck={false} disabled={disabled} value={value} onChange={(e) => setValue(e.target.value)} />
        <small>输入 JSON 值，例如 "2026-12-23"、123 或 null。只修正本次传输中的这一行，源库保持不变。</small>
      </>}
      {(correcting || conflict) && <div className="wb-line">
        {correcting && <button className="wb-primary" disabled={disabled} onClick={() => decide('correct')}>重新转换并继续</button>}
        {conflict && <>
          <button className="wb-primary" disabled={disabled} onClick={() => decide('skipDuplicates')}>保留已有行，仅插入新行</button>
          <button disabled={disabled} onClick={() => decide('updateDuplicates')}>按主键更新已有行并插入新行</button>
        </>}
        <button disabled={disabled} onClick={() => decide('reconfigure')}>回滚并修改配置</button>
        <button disabled={disabled} onClick={() => decide('skip')}>跳过当前表</button>
      </div>}
      {done && (
        <div className="wb-line">
          <span>
            {source ? '已保留查询结果，继续时不会再次读取。'
              : live.persistent ? '目标表已创建，停止迁移不会撤销建表。'
              : '当前表尚未提交，停止将回滚本表事务。'}
          </span>
          <button type="button" className="wb-primary wb-end" disabled={disabled} onClick={() => decide('continueSql')}>
            继续迁移 <ArrowRight />
          </button>
          {!live.persistent && <button disabled={disabled} onClick={() => decide('reconfigure')}>回滚并修改配置</button>}
        </div>
      )}
      {(editing || done || conflict || correcting) && (
        <small className="wb-muted">
          等待期间会占用连接，当前事务可能持有锁。已提交的批次不会回滚。
          {live.config?.timeout > 0 && `任务超时为 ${live.config.timeout} 秒，包含等待时间。`}
        </small>
      )}
    </>
  )
}
