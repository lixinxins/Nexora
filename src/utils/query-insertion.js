// An editor registers only while its tab is active. Never target the last hidden query.
let current
export function registerQueryEditor(connectionId, databaseName, editorRef) {
  const entry = { connectionId, databaseName, editorRef }
  current = entry
  return () => {
    if (current === entry) current = undefined
  }
}
export function insertInQuery(connectionId, databaseName, clause, fragment) {
  if (current?.connectionId !== connectionId || current.databaseName !== databaseName) return false
  return current.editorRef.current?.insertField(clause, fragment) ?? false
}

// Only modify a single, simple SELECT. For ambiguous SQL the caller opens a fresh query.
export function insertField(view, clause, fragment) {
  if (!view) return false
  const text = view.state.doc.toString()
  const masked = text.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|\x60[^\x60]*\x60|\[[^\]]*\]/g, (value) =>
    '_'.repeat(value.length)
  )
  if (!/^\s*select\b/i.test(masked) || /--|\/\*|#|;[\s\S]*\S|\b(union|intersect|except|into|with)\b/i.test(masked))
    return false
  const order = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'FETCH', 'FOR']
  const parts = [
    ...masked.matchAll(/\b(select|from|where|group\s+by|having|order\s+by|limit|offset|fetch|for)\b/gi)
  ].map((match) => ({
    key: match[0].toUpperCase().replace(/\s+/g, ' '),
    start: match.index,
    end: match.index + match[0].length
  }))
  if (
    !parts.some((p) => p.key === 'FROM') ||
    parts.some((p, i) => i && order.indexOf(parts[i - 1].key) >= order.indexOf(p.key))
  )
    return false
  const existing = parts.find((p) => p.key === clause)
  const next = parts.find((p) => order.indexOf(p.key) > order.indexOf(clause))
  const end = text.slice(0, next?.start ?? text.replace(/;?\s*$/, '').length).trimEnd().length
  const value = existing ? text.slice(existing.end, end).trim() : ''
  let from = end,
    insert
  if (!existing) insert = '\n' + clause + ' ' + fragment
  else if (!value) insert = ' ' + fragment
  else if (clause === 'SELECT' && value === '*') {
    from = end - 1
    insert = fragment
  } else if (clause === 'WHERE') {
    from = end - value.length
    insert = '(' + value + ') AND ' + fragment
  } else insert = ', ' + fragment
  view.dispatch({
    changes: { from, to: end, insert },
    selection: { anchor: from + insert.length },
    scrollIntoView: true
  })
  view.focus()
  return true
}
