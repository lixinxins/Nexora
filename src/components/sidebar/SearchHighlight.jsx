import { useSidebarStore } from '../../stores/useSidebarStore'
export default function SearchHighlight({ text }) {
  const search = useSidebarStore((state) => state.search.trim().toLowerCase())
  if (!search) return <>{text}</>
  const parts = []
  let start = 0
  let index = text.toLowerCase().indexOf(search)
  while (index !== -1) {
    parts.push(text.slice(start, index), <mark key={index}>{text.slice(index, index + search.length)}</mark>)
    start = index + search.length
    index = text.toLowerCase().indexOf(search, start)
  }
  parts.push(text.slice(start))
  return <>{parts}</>
}
