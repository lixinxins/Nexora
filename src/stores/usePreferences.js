import { create } from 'zustand'
import { defaults, fields, shortcuts, connectionKeys } from '../preferences/catalog'
import { LS_KEYS } from '../utils/localStorage-keys'

const storageKey = 'nexora.preferences.v1'
const legacy = {
  language: LS_KEYS.LANGUAGE,
  theme: LS_KEYS.THEME,
  density: LS_KEYS.SIDEBAR_DENSITY,
  sort: LS_KEYS.SIDEBAR_SORT,
  sidebarWidth: LS_KEYS.SIDEBAR_WIDTH,
  terminalSize: LS_KEYS.SSH_FONT_SIZE,
  riskGuard: LS_KEYS.HIGH_RISK_SQL_CONFIRM
}

export function validValue(row, value) {
  if (typeof value !== typeof row.initial) return false
  if (row.options) return row.options.some(([option]) => option === value)
  if (row.min != null) return Number.isInteger(value) && value >= row.min && value <= row.max
  if (row.shortcut)
    return (
      /^Mod\+(Shift\+)?([a-z0-9,./]|Enter)$/.test(value) &&
      ![
        'Mod+Shift+Enter',
        'Mod+Shift+s',
        'Mod+f',
        'Mod+h',
        'Mod+o',
        'Mod+c',
        'Mod+x',
        'Mod+v',
        'Mod+a',
        'Mod+z'
      ].includes(value)
    )
  return typeof value !== 'string' || value.length <= 512
}

export function parsePreferences(input) {
  if (
    input?.version !== 1 ||
    input.app !== 'Nexora' ||
    !input.values ||
    typeof input.values !== 'object' ||
    Array.isArray(input.values)
  )
    throw Error('无效的 Nexora 偏好文件')
  const values = { ...defaults }
  let count = 0
  for (const row of fields) {
    if (!Object.hasOwn(input.values, row.key)) continue
    const value = input.values[row.key]
    if (!validValue(row, value)) throw Error('无效的设置项 · ' + row.label)
    values[row.key] = value
    count++
  }
  if (!count) throw Error('未找到可导入的偏好')
  if (new Set(shortcuts.map((row) => values[row.key])).size !== shortcuts.length) throw Error('快捷键存在冲突')
  const overrides = {}
  for (const [id, settings] of Object.entries(input.overrides ?? {})) {
    if (!/^\d+$/.test(id) || !settings) continue
    const entries = fields.filter((row) => connectionKeys.includes(row.key) && validValue(row, settings[row.key]))
    if (entries.length) overrides[id] = Object.fromEntries(entries.map((row) => [row.key, settings[row.key]]))
  }
  return { values, overrides }
}

function load() {
  const values = { ...defaults }
  try {
    const json = localStorage.getItem(storageKey)
    if (json) return parsePreferences(JSON.parse(json))
    for (const row of fields) {
      if (!legacy[row.key]) continue
      const raw = localStorage.getItem(legacy[row.key])
      if (raw === null) continue
      const value =
        typeof row.initial === 'number' ? Number(raw) : typeof row.initial === 'boolean' ? raw === '1' : raw
      if (validValue(row, value)) values[row.key] = value
    }
  } catch {
    /* 损坏的旧偏好不阻塞启动。 */
  }
  return { values, overrides: {} }
}

export const usePreferences = create((set, get) => {
  function commit(values, overrides = get().overrides) {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ app: 'Nexora', version: 1, values, overrides }))
      set({ values, overrides, error: '' })
      return true
    } catch {
      set({ error: '无法保存偏好，请检查本地存储空间' })
      return false
    }
  }
  return {
    ...load(),
    error: '',
    update(key, value, scope) {
      const row = fields.find((item) => item.key === key)
      if (!row || !validValue(row, value)) return false
      const { values, overrides } = get()
      if (scope && connectionKeys.includes(key)) {
        return commit(values, { ...overrides, [scope]: { ...overrides[scope], [key]: value } })
      }
      if (row.shortcut && shortcuts.some((other) => other.key !== key && values[other.key] === value)) return false
      return commit({ ...values, [key]: value })
    },
    inherit(key, scope) {
      const { values, overrides } = get()
      if (!Object.hasOwn(overrides[scope] ?? {}, key)) return true
      const next = { ...overrides, [scope]: { ...overrides[scope] } }
      delete next[scope][key]
      if (!Object.keys(next[scope]).length) delete next[scope]
      return commit(values, next)
    },
    reset(page, scope) {
      if (!page) return commit({ ...defaults }, {})
      const { values, overrides } = get()
      const next = { ...overrides }
      if (scope && page.id === 'database') {
        delete next[scope]
        return commit(values, next)
      }
      const patch = Object.fromEntries(
        page.groups
          .flatMap((group) => group.fields)
          .filter((row) => row.key)
          .map((row) => [row.key, row.initial])
      )
      return commit({ ...values, ...patch })
    },
    restore(data) {
      return commit(data.values, data.overrides)
    }
  }
})

export const usePreference = (key) => usePreferences((s) => s.values[key])
export const getPreference = (key, id) => {
  const { values, overrides } = usePreferences.getState()
  return overrides[id]?.[key] ?? values[key]
}
export const setPreference = (key, value) => usePreferences.getState().update(key, value)
export function shortcutValue(event) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return ''
  const key = event.key === 'Enter' ? 'Enter' : event.key.toLowerCase()
  return 'Mod+' + (event.shiftKey ? 'Shift+' : '') + key
}
export function shortcutLabel(value) {
  const mac = navigator.userAgent.includes('Macintosh')
  return value
    .split('+')
    .map((key) =>
      key === 'Mod'
        ? mac
          ? '⌘'
          : 'Ctrl'
        : key === 'Shift' && mac
          ? '⇧'
          : key.length === 1
            ? key.toUpperCase()
            : key
    )
    .join(mac ? ' ' : ' + ')
}
