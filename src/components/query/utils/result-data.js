import { valueText, identifier, literal } from '../../../utils/sql-values.js'
export { valueText, identifier, literal }
export function uniqueColumns(columns) {
  const keys = new Set()
  return columns.map((col, i) => {
    const base = col || '字段 ' + (i + 1)
    let name = base,
      n = 1
    while (keys.has(name)) name = base + ' (' + ++n + ')'
    keys.add(name)
    return name
  })
}
export function sqlTarget({table,schema,dialect}) {
  const quote = dialect === 'mysql' ? s => '\x60' + s.replaceAll('\x60','\x60\x60') + '\x60' : identifier
  const target = [schema,table].filter(Boolean).map(quote).join('.')
  const eq = dialect === 'mysql' ? ' <=> ' : dialect === 'postgres' ? ' IS NOT DISTINCT FROM ' : ' IS '
  return {quote,target,eq}
}
export function insertSql(table, columns, row, editable) {
  const {quote,target} = sqlTarget(editable || {table})
  return (
    'INSERT INTO ' +
    target +
    ' (' +
    columns.map(quote).join(', ') +
    ') VALUES (' +
    row.map(literal).join(', ') +
    ');'
  )
}
export function buildChanges(item, changes) {
  const { fields, dialect } = item.editable
  const {quote, target, eq} = sqlTarget(item.editable)
  const names = item.columns.map(quote)
  const sql = []
  const params = {}
  let n = 0
  const bind = (v) => {
    if (typeof v === 'bigint') return v.toString()
    const key = ':v' + ++n
    params[key] = v
    return key
  }
  for (const [index, draft] of changes) {
    if (draft.add) {
      const selected = names.flatMap((_, i) => (draft.row[i] === undefined ? [] : [i]))
      sql.push(
        'INSERT INTO ' +
          target +
          (selected.length
            ? ' (' +
              selected.map((i) => names[i]).join(', ') +
              ') VALUES (' +
              selected.map((i) => bind(draft.row[i])).join(', ') +
              ')'
            : dialect === 'mysql' ? ' () VALUES ()' : ' DEFAULT VALUES')
      )
      continue
    }
    const before = item.rows[index]
    if (fields.some((field, i) => field.primary && before[i] == null)) throw Error('缺少有效主键，无法修改记录。')
    const where = ' WHERE ' + names.map((name, i) => name + eq + bind(before[i])).join(' AND ')
    if (draft.deleted) sql.push('DELETE FROM ' + target + where)
    else {
      const assignments = names.flatMap((name, i) =>
        fields[i].primary || draft.row[i] === before[i] ? [] : [name + ' = ' + bind(draft.row[i])]
      )
      if (assignments.length) sql.push('UPDATE ' + target + ' SET ' + assignments.join(', ') + where)
    }
  }
  return { text: sql.join(';\n'), params, edits: true }
}

function safe(v) {
  const text = valueText(v)
  return typeof v === 'string' && /^[\s]*[=+\-@]/.test(text) ? "'" + text : text
}
const csv = (v) => '"' + safe(v).replaceAll('"', '""') + '"'
const xml = (v) =>
  valueText(v)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
function csvRows(rows, options) {
  return rows.map((row) => row.map(csv).join(options?.delimiter ?? ',')).join('\r\n')
}
function csvPrefix(options) {
  return options?.encoding === 'utf8' ? '' : '\uFEFF'
}
export function serialize(columns, rows, format, table, options) {
  if (format === 'sql') return rows.map((r) => insertSql(table, columns, r)).join('\n')
  if (format === 'json')
    return JSON.stringify(
      rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
      (_, v) => (typeof v === 'bigint' || v instanceof Uint8Array ? valueText(v) : v),
      2
    )
  if (format === 'xml')
    return (
      '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?>' +
      '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Result"><Table>' +
      [columns, ...rows]
        .map(
          (row) =>
            '<Row>' +
            row.map((v) => '<Cell><Data ss:Type="String">' + xml(v) + '</Data></Cell>').join('') +
            '</Row>'
        )
        .join('') +
      '</Table></Worksheet></Workbook>'
    )
  return csvPrefix(options) + csvRows(options?.header === false ? rows : [columns, ...rows], options)
}
export const spreadsheetText = (rows) =>
  rows
    .map((row) =>
      row
        .map((v) => {
          const text = safe(v)
          return /["\t\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
        })
        .join('\t')
    )
    .join('\n')

export const tsv = (rows) => rows.map((r) => r.map((v) => safe(v).replace(/[\r\n\t]/g, ' ')).join('\t')).join('\n')
export function download(blob, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}

// Write one page at a time when a file handle is available. WebViews fall back to a bounded Blob.
export async function exportCursor(request, format, name, table, onProgress, signal, openWriter, onSaved) {
  let writer
  if (openWriter) writer = await openWriter(name)
  else if (window.showSaveFilePicker) {
    const file = await window.showSaveFilePicker({ suggestedName: name })
    writer = await file.createWritable()
  }
  const chunks = []
  let bytes = 0,
    count = 0
  async function write(text) {
    if (signal.aborted) throw Error('已取消导出')
    if (writer) return writer.write(text)
    const chunk = new Blob([text])
    bytes += chunk.size
    if (bytes > 128 * 1024 * 1024) throw Error('本地下载限 128 MB，请缩小查询范围后再试。')
    chunks.push(chunk)
  }
  try {
    if (format === 'json') await write('[')
    if (format === 'csv')
      await write(
        csvPrefix(request.csv) +
          (request.csv?.header === false ? '' : csvRows([request.columns], request.csv) + '\r\n')
      )
    const consume = async (rows) => {
      if (!rows.length) return
      if (format === 'json')
        await write((count ? ',' : '') + serialize(request.columns, rows, format, table).slice(1, -1))
      else if (format === 'csv') await write(csvRows(rows, request.csv) + '\r\n')
      else await write(serialize(request.columns, rows, format, table) + '\n')
      count += rows.length
      onProgress(count)
    }
    await consume(request.rows)
    await request.stream(consume, signal)
    if (format === 'json') await write(']')
    if (signal.aborted) throw Error('已取消导出')
    if (writer) {
      const result = await writer.close()
      onSaved?.(result)
    } else download(new Blob(chunks), name)
    return count
  } catch (err) {
    if (writer) await writer.abort().catch(() => {})
    throw err
  }
}
