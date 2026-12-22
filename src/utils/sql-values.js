export function valueText(value) {
  if (value == null) return 'NULL'
  if (value instanceof Uint8Array) return Array.from(value, (b) => b.toString(16).padStart(2, '0')).join('')
  return typeof value === 'object'
    ? JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v))
    : String(value)
}
export const identifier = (name) => '"' + name.replaceAll('"', '""') + '"'
export function literal(v) {
  if (v == null) return 'NULL'
  if (v instanceof Uint8Array) return "X'" + valueText(v) + "'"
  if (typeof v === 'number' || typeof v === 'bigint') return String(v)
  return "'" + valueText(v).replaceAll("'", "''") + "'"
}
