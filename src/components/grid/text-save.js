export const isLongText = value => typeof value === 'string' && value.length > 4096

export function reviewText(value) {
  return typeof value === 'string' && value.length > 512
    ? value.slice(0, 240) + ' …（中间已省略）… ' + value.slice(-120)
    : value
}

// Only the final changePage call can write to the database. Keep the draft
// intact so an interrupted upload or a conflict can be retried.
export async function saveChanges(api, options, progress) {
  const texts = []
  const edits = options.edits.map(edit => {
    if (!api.stageText || !edit.changes || edit.deleted) return edit
    const changes = { ...edit.changes }
    for (const [column, value] of Object.entries(changes)) {
      if (!isLongText(value)) continue
      changes[column] = { stagedText: texts.length, length: value.length }
      texts.push(value)
    }
    return { ...edit, changes }
  })
  const upload = texts.length ? crypto.randomUUID() : undefined
  const total = texts.reduce((sum, text) => sum + text.length, 0)
  let sent = 0
  let percent = -1
  try {
    for (const [key, text] of texts.entries()) {
      let offset = 0
      while (offset < text.length) {
        let end = Math.min(offset + 65536, text.length)
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
        const chunk = text.slice(offset, end)
        const result = await api.stageText({ token: options.token, upload, key, offset, chunk })
        if (!result.success) throw Error(result.message)
        sent += chunk.length
        offset = end
        const next = Math.floor(100 * sent / total)
        if (next !== percent) {
          percent = next
          progress({ label: '正在传输长文本', percent })
        }
      }
    }
    progress({ label: '正在核对记录并写入数据库' })
    const result = await api.changePage({ ...options, edits, upload })
    if (!result.success && upload) await api.stageText({ token: options.token, upload, discard: true })
    return result
  } catch (error) {
    if (upload) await api.stageText({ token: options.token, upload, discard: true })
    throw error
  }
}
