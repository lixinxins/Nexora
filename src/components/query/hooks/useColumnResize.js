/**
 * 表格列宽拖拽调整 hook
 * 根据列名和数据内容自动计算最佳列宽，支持鼠标拖拽自定义列宽。
 */
import { useMemo, useState } from 'react'
/**
 * 表格列宽拖拽调整 hook
 * @param columns - 结果列名数组
 * @param rows - 结果行数据，用于采样计算列宽
 * @returns 自定义列宽状态、计算后的列宽 Map、拖拽开始处理函数
 */
export function useColumnResize(columns, rows) {
  const [customColumnWidths, setCustomColumnWidths] = useState({})
  /**
   * 计算各列最佳宽度
   * 策略：取列名和前 50 行数据中最长字符串长度，乘以 9px 字符宽度 + 32px 内边距，
   * 限制在 130px ~ 400px 之间。用户手动拖拽过的列优先使用自定义宽度。
   */
  const columnWidthMap = useMemo(() => {
    const map = new Map()
    if (!columns) return map
    for (const col of columns) {
      if (Object.hasOwn(customColumnWidths, col)) {
        map.set(col, customColumnWidths[col])
        continue
      }
      let maxLen = col.length
      if (rows) {
        const sampleCount = Math.min(rows.length, 50)
        for (let i = 0; i < sampleCount; i++) {
          const val = rows[i][col]
          const strLen =
            val === null || val === undefined ? 4 : val instanceof Uint8Array ? 18 : String(val).length
          if (strLen > maxLen) maxLen = strLen
        }
      }
      const calculatedWidth = Math.min(Math.max(maxLen * 9 + 32, 130), 400)
      map.set(col, calculatedWidth)
    }
    return map
  }, [columns, rows, customColumnWidths])
  /** 列宽拖拽开始：拖拽期间直接调整 col 宽度，松手后统一提交一次状态 */
  const handleColumnResizeStart = (e, column) => {
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startWidth = columnWidthMap.get(column) ?? 150
    const th = e.currentTarget.closest('th')
    const table = th?.closest('table')
    const index = th?.parentElement ? [...th.parentElement.children].indexOf(th) : -1
    const col = index > 0 ? table?.querySelector(`colgroup col:nth-child(${index + 1})`) : null
    let next = startWidth
    const handleMouseMove = (moveEvent) => {
      next = Math.max(70, startWidth + moveEvent.clientX - startX)
      if (col) col.style.width = next + 'px'
    }
    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      if (next !== startWidth) setCustomColumnWidths((prev) => ({ ...prev, [column]: next }))
    }
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }
  return { customColumnWidths, setCustomColumnWidths, columnWidthMap, handleColumnResizeStart }
}
