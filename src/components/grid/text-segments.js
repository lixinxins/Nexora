// Segment boundaries must not split a UTF-16 surrogate pair or a CRLF.
export function textSegments(text) {
  const parts = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + 16384, text.length)
    if (end < text.length) {
      const newline = start + text.slice(start, end).lastIndexOf("\n")
      if (newline >= start + 8192) end = newline + 1
      else if (/[\uD800-\uDBFF]/.test(text[end - 1]) || (text[end - 1] === '\r' && text[end] === '\n')) end--
    }
    parts.push(text.slice(start, end))
    start = end
  }
  return parts.length ? parts : ['']
}
