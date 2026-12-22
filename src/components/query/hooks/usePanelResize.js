/**
 * 编辑器与结果面板的高度拖拽调整 hook
 * 拖拽期间直接写容器高度，松手后只提交一次状态，避免逐像素触发工作区重渲染。
 */
import { useLayoutEffect, useRef, useState } from 'react'

export function usePanelResize(workspaceRef, shellRef) {
  const [editorHeightPercent, setEditorHeightPercent] = useState(38)
  const dragState = useRef(null)
  const frame = useRef(0)
  const pending = useRef(38)

  // 拖拽期间若发生其他重渲染，React 会用旧百分比覆盖高度，这里重新写回拖拽值
  useLayoutEffect(() => {
    if (dragState.current && shellRef?.current) shellRef.current.style.height = pending.current + '%'
  })

  const handleResizeMouseMove = (event) => {
    if (!dragState.current || !workspaceRef.current) return
    const deltaY = event.clientY - dragState.current.startY
    const workspaceHeight = workspaceRef.current.getBoundingClientRect().height
    const percentDelta = (deltaY / workspaceHeight) * 100
    pending.current = Math.max(15, Math.min(85, dragState.current.startHeight + percentDelta))
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      if (shellRef?.current) shellRef.current.style.height = pending.current + '%'
    })
  }

  const handleResizeMouseUp = () => {
    dragState.current = null
    document.removeEventListener('mousemove', handleResizeMouseMove)
    document.removeEventListener('mouseup', handleResizeMouseUp)
    if (frame.current) cancelAnimationFrame(frame.current)
    frame.current = 0
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    setEditorHeightPercent(pending.current)
  }

  const handleResizeMouseDown = (event) => {
    event.preventDefault()
    dragState.current = { startY: event.clientY, startHeight: editorHeightPercent }
    pending.current = editorHeightPercent
    document.addEventListener('mousemove', handleResizeMouseMove)
    document.addEventListener('mouseup', handleResizeMouseUp)
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  return { editorHeightPercent, handleResizeMouseDown }
}
