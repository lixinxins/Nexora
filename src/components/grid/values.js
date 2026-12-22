import { valueText } from '../../utils/sql-values'
export const defaultValue = { useDefault: true }
export const textOf = (v) =>
  v?.useDefault || v === undefined
    ? '默认值'
    : v?.deferred === 'binary'
      ? '二进制 · ' + v.size + ' 字节'
      : v?.deferred
        ? v.preview + '…'
        : valueText(v)

export function inputKind(type = '') {
  if (/bool/i.test(type)) return 'boolean'
  if (/blob|binary/i.test(type)) return 'file'
  if (/json/i.test(type)) return 'json'
  if (/xml/i.test(type)) return 'xml'
  if (/datetime|timestamp/i.test(type)) return 'datetime-local'
  if (/^time\b/i.test(type)) return 'time'
  if (/^date\b/i.test(type)) return 'date'
  if (/int/i.test(type)) return 'integer'
  if (/float|double|real|numeric|decimal/i.test(type)) return 'decimal'
  return 'text'
}
export function validate(field, v) {
  if (v === undefined) return
  if (v?.useDefault) {
    if (!field.nullable && field.defaultSql == null && !field.auto) throw Error(field.name + ' 没有可用的默认值')
    return
  }
  if (v === null) {
    if (!field.nullable) throw Error(field.name + ' 不允许空值')
    return
  }
  const kind = inputKind(field.type)
  if (kind === 'integer' && !/^[+-]?\d+$/.test(String(v))) throw Error(field.name + ' 需要整数')
  if (kind === 'integer' && (BigInt(v) < -9223372036854775808n || BigInt(v) > 9223372036854775807n))
    throw Error(field.name + ' 超出 64 位整数范围')
  if (kind === 'boolean' && !['0', '1', false, true, 0, 1].includes(v)) throw Error(field.name + ' 请选择是或否')
  if (
    kind === 'date' &&
    (!/^\d{4}-\d\d-\d\d$/.test(v) ||
      !Number.isFinite(Date.parse(v)) ||
      new Date(v).toISOString().slice(0, 10) !== v)
  )
    throw Error(field.name + ' 需要有效日期')
  if (kind === 'time' && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(v))
    throw Error(field.name + ' 需要有效时间')
  if (
    kind === 'datetime-local' &&
    (!/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(v) || !Number.isFinite(Date.parse(String(v).replace(' ', 'T'))))
  )
    throw Error(field.name + ' 需要有效的日期和时间')
  if (kind === 'decimal' && (!String(v).trim() || !Number.isFinite(Number(v))))
    throw Error(field.name + ' 需要有效数字')
  if (kind === 'json')
    try {
      JSON.parse(v)
    } catch {
      throw Error(field.name + ' 的 JSON 格式无效')
    }
  if (kind === 'xml' && new DOMParser().parseFromString(v, 'application/xml').querySelector('parsererror'))
    throw Error('文档格式无效')
  if (kind === 'file' && !(v instanceof Uint8Array)) throw Error('请先选择文件')
}
