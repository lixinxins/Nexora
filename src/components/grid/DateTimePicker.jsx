import { useState } from 'react'
import { CalendarBlank, CaretLeft, CaretRight, CaretUp, CaretDown, Clock } from '@phosphor-icons/react'

const pad = n => String(n).padStart(2, '0')
const localDate = d => [String(d.getFullYear()).padStart(4, '0'), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
const localTime = d => [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')
const monthOf = day => new Date(day.slice(0, 7) + '-01T12:00:00')

export default function DateTimePicker({ kind, text, original, change }) {
  const hasDay = kind !== 'time'
  const hasTime = kind !== 'date'
  const today = localDate(new Date())
  const day = hasDay ? text.split(/[ T]/)[0] : ''
  const time = hasDay ? text.split(/[ T]/)[1] : text
  const [month, setMonth] = useState(() => monthOf(/^\d{4}-(0[1-9]|1[012])-/.test(day) ? day : today))
  const first = (month.getDay() + 6) % 7
  const [clock, fraction] = (time || '00:00:00').split('.')
  const parts = clock.split(':')
  const combine = (d, t) => change(hasDay ? (hasTime ? d + ' ' + t : d) : t)
  function input(value) {
    const next = value.replace(/^(\d{4}-\d\d-\d\d)T/, '$1 ')
    if (hasDay && /^\d{4}-(0[1-9]|1[012])-/.test(next)) setMonth(monthOf(next))
    change(next)
  }
  function shift(offset) {
    const next = new Date(month)
    next.setMonth(next.getMonth() + offset)
    if (next.getFullYear() >= 1 && next.getFullYear() <= 9999) setMonth(next)
  }
  function step(index, delta) {
    const values = [24, 60, 60].map((limit, i) => {
      const n = Number(parts[i]) || 0
      return pad((n + limit + (i === index ? delta : 0)) % limit)
    })
    combine(day || today, values.join(':') + (fraction ? '.' + fraction : ''))
  }
  function now() {
    const d = new Date()
    setMonth(monthOf(localDate(d)))
    combine(localDate(d), localTime(d))
  }
  return (
    <div className={'nt-picker' + (hasDay ? ' with-days' : '')}>
      {hasDay && (
        <div className="nt-calendar">
          <div className="nt-month">
            <button aria-label="上个月" onClick={() => shift(-1)}><CaretLeft /></button>
            <strong aria-live="polite">{month.getFullYear()} 年 {month.getMonth() + 1} 月</strong>
            <button aria-label="下个月" onClick={() => shift(1)}><CaretRight /></button>
          </div>
          <div className="nt-days">
            {Array.from('一二三四五六日', label => <span key={label}>{label}</span>)}
            {Array.from({ length: 42 }, (_, i) => {
              const d = new Date(month)
              d.setDate(i - first + 1)
              const key = localDate(d)
              return (
                <button key={key} aria-label={key} aria-pressed={key === day}
                  aria-current={key === today ? 'date' : undefined}
                  disabled={d.getFullYear() < 1 || d.getFullYear() > 9999}
                  className={d.getMonth() === month.getMonth() ? '' : 'adjacent'}
                  onClick={() => { setMonth(monthOf(key)); combine(key, time || '00:00:00') }}>
                  {d.getDate()}
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="nt-picker-controls">
        <label>
          <span>{hasDay ? <CalendarBlank /> : <Clock />}{hasDay ? (hasTime ? '日期和时间' : '日期') : '时间'}</span>
          <input type="text" value={text} spellCheck={false} onChange={e => input(e.target.value)}
            placeholder={hasDay ? (hasTime ? 'YYYY-MM-DD HH:mm:ss' : 'YYYY-MM-DD') : 'HH:mm:ss'} />
        </label>
        {hasTime && (
          <div className="nt-clock">
            {['时', '分', '秒'].map((unit, i) => (
              <div key={unit}>
                <button aria-label={'增加' + unit} onClick={() => step(i, 1)}><CaretUp /></button>
                <strong>{pad(Number(parts[i]) || 0)}</strong>
                <span>{unit}</span>
                <button aria-label={'减少' + unit} onClick={() => step(i, -1)}><CaretDown /></button>
              </div>
            ))}
          </div>
        )}
        <div className="nt-shortcuts">
          <button onClick={now}>{hasTime ? '此刻' : '今天'}</button>
          {hasTime && <button onClick={() => combine(day || today, '00:00:00')}>零点</button>}
          {typeof original === 'string' && <button onClick={() => input(original)}>恢复原值</button>}
        </div>
      </div>
    </div>
  )
}
