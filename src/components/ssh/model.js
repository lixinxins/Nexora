export const themes = {
  one: ['#282c34', '#abb2bf', '#61afef', '#414b60'],
  dracula: ['#282a36', '#f8f8f2', '#ff79c6', '#44475a'],
  solar: ['#002b36', '#93a1a1', '#2aa198', '#174654'],
  github: ['#0d1117', '#e6edf3', '#58a6ff', '#264f78'],
  light: ['#ffffff', '#13213e', '#2149e0', '#ccdeff']
}
export const envLabel = { production: 'PROD', staging: 'TEST', development: 'DEV' }
export function identity(c) {
  return [
    envLabel[c.environment],
    c.name,
    (c.username || c.ssh?.username || '?') + '@' + c.host + ':' + (c.port || 22)
  ]
    .filter(Boolean)
    .join(' · ')
}
export const statusLabel = { online: '已连接', offline: '已断开', connecting: '连接中', failed: '连接失败' }
export const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
export const cleanPaste = (text) =>
  text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ')
export function commandText(text, execute) {
  const safe = cleanPaste(text).replace(/\n+$/, '')
  if (!execute && safe.includes('\n')) throw Error('多行内容请先在编辑框中整理为单行')
  return safe.replaceAll('\n', '\r') + (execute ? '\r' : '')
}
export function loadLocal(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem('nx.ssh.' + key)) ?? fallback
  } catch {
    return fallback
  }
}
export function saveLocal(key, value) {
  localStorage.setItem('nx.ssh.' + key, JSON.stringify(value))
}
export function elapsed(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
export function metrics(prev, next) {
  if (!prev || !next || next.time <= prev.time) return {}
  const rate = (key) =>
    next[key] != null && prev[key] != null && next[key] >= prev[key]
      ? (next[key] - prev[key]) / (next.time - prev.time)
      : null
  const total = rate('total'),
    idle = rate('idle')
  return {
    cpu: total && idle != null ? Math.max(0, 100 * (1 - idle / total)) : null,
    rx: rate('rx'),
    tx: rate('tx'),
    read: rate('read'),
    write: rate('write')
  }
}

// 仅记录是否可能还有未提交的输入，绝不保留输入内容。
export function pendingAfter(pending, data) {
  const last = Math.max(
    data.lastIndexOf('\r'),
    data.lastIndexOf('\n'),
    data.lastIndexOf('\x03'),
    data.lastIndexOf('\x15')
  )
  if (last >= 0) return last < data.length - 1
  return pending || data.length > 0
}
