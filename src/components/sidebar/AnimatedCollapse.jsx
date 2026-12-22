import { useEffect, useState } from 'react'
export default function AnimatedCollapse({ open, children, className = '' }) {
  const [mounted, setMounted] = useState(open)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (!open) {
      setExpanded(false)
      const timer = window.setTimeout(() => setMounted(false), 220)
      return () => window.clearTimeout(timer)
    }
    setMounted(true)
    const frame = requestAnimationFrame(() => setExpanded(true))
    return () => cancelAnimationFrame(frame)
  }, [open])
  return (
    <div
      className={`sidebar-collapse${expanded ? ' expanded' : ''} ${className}`}
      inert={!open}
      aria-hidden={!open}
    >
      <div>{mounted || open ? children : null}</div>
    </div>
  )
}
