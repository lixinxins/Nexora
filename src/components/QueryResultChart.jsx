import { useMemo, useState, useRef } from 'react'
import { download } from './query/utils/result-data'

const types = {
  bar: '柱状图',
  line: '折线图',
  pie: '饼图',
  horizontal: '条形图',
  area: '面积图',
  ring: '环形图',
  scatter: '散点图',
  stack: '堆叠图',
  metric: '指标卡'
}
const color = (i) => 'var(--chart-series-' + ((i % 7) + 1) + ')'
const num = (v) => {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim())) return null
  const n = Number(v)
  return Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) ? n : null
}
const fmt = (n) =>
  n == null ? '—' : Number(n.toPrecision(6)).toLocaleString('zh-CN', { maximumSignificantDigits: 6 })
const short = (s, n = 12) => (s.length > n ? s.slice(0, n) + '…' : s)

function aggregate(rows, category, series, method, limit) {
  const groups = new Map()
  for (const row of rows) {
    const label = String(row[category] ?? 'NULL')
    const key = method === 'none' ? groups.size : row[category]
    if (!groups.has(key)) {
      if (groups.size >= limit) {
        if (method === 'none') break
        continue
      }
      groups.set(key, { label, values: series.map(() => null), counts: series.map(() => 0) })
    }
    const g = groups.get(key)
    series.forEach((col, i) => {
      const value = num(row[col])
      if (value === null) return
      g.counts[i]++
      if (method === 'count') g.values[i] = g.counts[i]
      else if (method === 'max') g.values[i] = Math.max(g.values[i] ?? -Infinity, value)
      else if (method === 'min') g.values[i] = Math.min(g.values[i] ?? Infinity, value)
      else g.values[i] = (g.values[i] ?? 0) + value
    })
  }
  return Array.from(groups.values(), (g) => ({
    ...g,
    values: g.values.map((v, i) => (method === 'avg' && v != null ? v / g.counts[i] : v))
  }))
}
function Pie({ data, ring }) {
  const total = data.reduce((s, d) => s + (d.values[0] ?? 0), 0)
  if (!total || data.some((d) => d.values[0] < 0))
    return (
      <text x="450" y="210" textAnchor="middle">
        占比图需要非负数据，且合计大于零
      </text>
    )
  let start = 0
  const radius = ring ? 110 : 73
  return (
    <>
      {data.map(({ values: [v], label }, i) => {
        if (!v) return null
        const length = (v / total) * 100
        const offset = start
        start += length
        return (
          <circle
            key={i}
            cx="270"
            cy="200"
            r={radius}
            transform="rotate(-90 270 200)"
            stroke={color(i)}
            fill="none"
            pathLength="100"
            strokeWidth={ring ? 65 : 146}
            strokeDasharray={length + ' ' + (100 - length)}
            strokeDashoffset={-offset}
          >
            <title>
              {label} · {fmt(v)} ({fmt(length)}%)
            </title>
          </circle>
        )
      })}
      {ring && (
        <text x="270" y="205" textAnchor="middle" fontSize="20">
          {fmt(total)}
        </text>
      )}
      {data.slice(0, 12).map(({ label, values: [v] }, i) => (
        <g key={i} transform={'translate(505 ' + (44 + i * 27) + ')'}>
          <rect width="10" height="10" fill={color(i)} rx="2" />
          <text x="18" y="10">
            {short(label, 20)}
          </text>
          <text x="325" y="10" textAnchor="end">
            {fmt(v)}
          </text>
        </g>
      ))}
      {data.length > 12 && (
        <text x="505" y="387">
          另有 {data.length - 12} 项，悬停查看
        </text>
      )}
    </>
  )
}
function Plot({ type, data, series, columns }) {
  const stack = type === 'stack',
    horizontal = type === 'horizontal',
    scatter = type === 'scatter'
  const vals = data.flatMap((d) =>
    stack
      ? [d.values.reduce((s, n) => s + Math.max(0, n), 0), d.values.reduce((s, n) => s + Math.min(0, n), 0)]
      : d.values.filter((n) => n != null)
  )
  const low = Math.min(0, ...vals),
    high = Math.max(0, ...vals) || (low === 0 ? 1 : 0)
  const xVals = data.map((d) => num(d.label)).filter((n) => n != null)
  const left = Math.min(...xVals),
    right = Math.max(...xVals)
  const pos = (v) => (v - low) / (high - low)
  const y = (v) => 350 - pos(v) * 290
  const x = (v) => 138 + pos(v) * 710
  const step = (horizontal ? 290 : 770) / Math.max(data.length, 1)
  const at = (i) =>
    scatter ? 90 + ((num(data[i].label) - left) / (right - left || 1)) * 770 : 90 + step * (i + 0.5)
  const base = y(0)
  const bars = ['bar', 'stack', 'horizontal'].includes(type)
  const width = Math.min(52, (0.76 * step) / (stack ? 1 : series.length))
  if (scatter && !xVals.length)
    return (
      <text x="450" y="210" textAnchor="middle">
        请选择数值型 X 轴字段
      </text>
    )
  return (
    <>
      {series.map((c, i) => (
        <g key={c} transform={'translate(' + (100 + i * 300) + ' 16)'}>
          <rect fill={color(i)} width="10" height="10" rx="2" />
          <text x="17" y="10">
            {columns[c]}
          </text>
        </g>
      ))}
      {Array.from({ length: 6 }, (_, i) => {
        const v = low + ((high - low) * i) / 5
        return horizontal ? (
          <g key={i}>
            <path d={'M' + x(v) + ' 60v290'} stroke="var(--border)" />
            <text x={x(v)} y="375" textAnchor="middle">
              {fmt(v)}
            </text>
          </g>
        ) : (
          <g key={i}>
            <path d={'M90 ' + y(v) + 'h770'} stroke="var(--border)" />
            <text x="82" y={y(v) + 4} textAnchor="end">
              {fmt(v)}
            </text>
          </g>
        )
      })}
      <path d={horizontal ? 'M' + x(0) + ' 60v290' : 'M90 ' + base + 'h770'} stroke="var(--text-secondary)" />
      {scatter &&
        Array.from({ length: 6 }, (_, i) => (
          <text key={i} x={90 + i * 154} y="375" textAnchor="middle">
            {fmt(left + ((right - left) * i) / 5)}
          </text>
        ))}
      {data.map(
        (d, i) =>
          !scatter &&
          i % Math.ceil(data.length / 9) === 0 && (
            <text
              key={i}
              x={horizontal ? 126 : at(i)}
              y={horizontal ? 64 + step * (i + 0.5) : 376}
              textAnchor={horizontal ? 'end' : 'middle'}
            >
              {short(d.label, horizontal ? 13 : 9)}
            </text>
          )
      )}
      {series.map((c, j) => {
        let path = '',
          area = '',
          last = null
        data.forEach((d, i) => {
          const v = d.values[j]
          if (v == null) {
            last = null
            return
          }
          path += (last == null ? 'M' : 'L') + at(i) + ' ' + y(v)
          if (last != null)
            area +=
              'M' +
              at(i - 1) +
              ' ' +
              base +
              'L' +
              at(i - 1) +
              ' ' +
              y(last) +
              'L' +
              at(i) +
              ' ' +
              y(v) +
              'L' +
              at(i) +
              ' ' +
              base +
              'Z'
          last = v
        })
        return (
          <g key={c} fill={color(j)}>
            {type === 'area' && <path d={area} opacity=".23" />}
            {!bars && !scatter && <path stroke={color(j)} strokeWidth="2.6" fill="none" d={path} />}
            {data.map(({ label, values }, i) => {
              const v = values[j]
              if (v == null || (scatter && num(label) == null)) return null
              const prev = stack && j && values[0] * v > 0 ? values[0] : 0
              const start = at(i) - (width * (stack ? 1 : series.length)) / 2 + (stack ? 0 : width * j)
              return (
                <g key={i}>
                  <title>
                    {label} · {columns[c]} · {fmt(v)}
                  </title>
                  {horizontal ? (
                    <rect
                      x={Math.min(x(0), x(v))}
                      y={60 + step * (i + 0.5) + width * (j - series.length / 2)}
                      height={width}
                      width={Math.abs(x(v) - x(0))}
                      rx="2"
                    />
                  ) : bars ? (
                    <rect
                      x={start}
                      width={width}
                      y={Math.min(y(prev), y(v + prev))}
                      height={Math.abs(y(prev) - y(prev + v))}
                      rx="2"
                    />
                  ) : (
                    <circle cx={at(i)} cy={y(v)} r={scatter ? 4 : 3} />
                  )}
                </g>
              )
            })}
          </g>
        )
      })}
    </>
  )
}

export default function QueryResultChart({ columns, rows }) {
  const numeric = useMemo(
    () => columns.flatMap((_, i) => (rows.some((row) => num(row[i]) != null) ? [i] : [])),
    [columns, rows]
  )
  const [type, setType] = useState('bar')
  const [category, setCategory] = useState(
    Math.max(
      0,
      columns.findIndex((_, i) => !numeric.includes(i))
    )
  )
  const [value, setValue] = useState(numeric.find((i) => !/(^id$|_id$)/i.test(columns[i])) ?? numeric[0])
  const [second, setSecond] = useState(-1)
  const [method, setMethod] = useState('none')
  const [limit, setLimit] = useState(30)
  const svg = useRef(null)
  const pie = type === 'pie' || type === 'ring'
  const series = useMemo(
    () => (!pie && second >= 0 && second !== value ? [value, second] : [value]),
    [value, second, pie]
  )
  const data = useMemo(
    () => aggregate(rows, category, series, method, limit),
    [rows, category, series, method, limit]
  )
  function save() {
    const clone = svg.current.cloneNode(true)
    const style = getComputedStyle(svg.current)
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', '900')
    clone.setAttribute('height', '405')
    const xml = new XMLSerializer()
      .serializeToString(clone)
      .replace(/var\((--[\w-]+)\)/g, (_, key) => style.getPropertyValue(key).trim())
    download(new Blob([xml], { type: 'image/svg+xml' }), 'chart.svg')
  }
  if (!numeric.length) return <div className="query-chart-empty">当前结果没有可安全绘制的数值</div>
  const options = numeric.map((i) => (
    <option value={i} key={i}>
      {columns[i]}
    </option>
  ))
  return (
    <div className="query-chart-view">
      <div className="query-chart-config">
        <div className="query-chart-types">
          {Object.entries(types).map(([id, name]) => (
            <button key={id} aria-pressed={id === type} onClick={() => setType(id)}>
              {name}
            </button>
          ))}
        </div>
        <label>
          {type === 'scatter' ? 'X 轴' : '分类字段'}
          <select value={category} onChange={(e) => setCategory(+e.target.value)}>
            {columns.map((name, i) => (
              <option value={i} key={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          数值字段
          <select value={value} onChange={(e) => setValue(+e.target.value)}>
            {options}
          </select>
        </label>
        {!pie && (
          <label>
            对比字段
            <select value={second} onChange={(e) => setSecond(+e.target.value)}>
              <option value="-1">无</option>
              {options}
            </select>
          </label>
        )}
        <label>
          按分类聚合
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {Object.entries({
              none: '不聚合',
              sum: '合计',
              avg: '平均值',
              count: '数值计数',
              max: '最大值',
              min: '最小值'
            }).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          展示范围
          <select value={limit} onChange={(e) => setLimit(+e.target.value)}>
            {[10, 30, 100, 500].map((n) => (
              <option key={n} value={n}>
                前 {n} 项
              </option>
            ))}
          </select>
        </label>
        <span>
          已载入视图 {rows.length} 行 · 绘制 {data.length} 项，忽略空值及不安全整数
        </span>
      </div>
      <div className="nq-plot">
        <button onClick={save}>导出 SVG</button>
        <svg
          ref={svg}
          viewBox="0 0 900 405"
          fill="var(--text-secondary)"
          fontSize="14"
          role="img"
          aria-label={types[type]}
        >
          <rect width="900" height="405" fill="var(--bg-elevated)" />
          {pie ? (
            <Pie data={data} ring={type === 'ring'} />
          ) : type === 'metric' ? (
            series.map((c, i) => {
              const values = data.flatMap((d) => (d.values[i] == null ? [] : [d.values[i]]))
              return (
                <g
                  key={c}
                  transform={'translate(' + (series.length === 1 ? 450 : 245 + i * 400) + ' 190)'}
                  textAnchor="middle"
                >
                  <text y="-28">{columns[c]} · 展示项合计</text>
                  <text fontSize="40" fill={color(i)} y="28">
                    {fmt(values.length ? values.reduce((s, v) => s + v, 0) : null)}
                  </text>
                </g>
              )
            })
          ) : (
            <Plot type={type} data={data} series={series} columns={columns} />
          )}
        </svg>
      </div>
    </div>
  )
}
