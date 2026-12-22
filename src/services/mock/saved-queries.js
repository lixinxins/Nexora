// 命名查询与自动草稿分开存放，不参与草稿淘汰或模拟数据库的会话重置。
const storageKey = 'nexora.saved-queries.v1'

function list() {
  try {
    const items = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (
      !Array.isArray(items) ||
      items.some(
        (item) =>
          !item ||
          typeof item.id !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.sql !== 'string' ||
          typeof item.scope !== 'string'
      )
    ) {
      throw Error()
    }
    return items
  } catch {
    throw Error('无法读取本机保存的查询')
  }
}

function write(items) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(items))
    return items
  } catch {
    throw Error('保存查询失败，请检查本机存储空间')
  }
}

function save({ id, scope, name, sql }) {
  name = name.trim()
  if (!name) throw Error('请输入查询名称')
  const items = list()
  const current = items.find((item) => item.id === id)
  if (id && current?.scope !== scope) throw Error('原查询已不可用，请重新打开')
  // 仅重命名时，以最新保存的文本为准，不读取编辑器里的未提交修改。
  if (sql === undefined && current) sql = current.sql
  if (!sql?.trim()) throw Error('请输入 SQL 语句')
  if (
    items.some((item) => item.scope === scope && item.id !== id && item.name.toLowerCase() === name.toLowerCase())
  ) {
    throw Error('此数据库已有同名查询，请换一个名称')
  }
  const saved = { id: id || crypto.randomUUID(), scope, name, sql }
  const next = current ? items.map((item) => (item.id === id ? saved : item)) : [saved, ...items]
  return { saved, items: write(next) }
}

function remove({ id, scope }) {
  const items = list()
  const remaining = items.filter((item) => item.id !== id || item.scope !== scope)
  if (remaining.length === items.length) throw Error('原查询已不可用，请重新打开')
  return write(remaining)
}

export const savedQueries = { list, save, remove }
