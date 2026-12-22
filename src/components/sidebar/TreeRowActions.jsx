import { useState } from 'react'
import { ArrowSquareOut, ArrowsClockwise, Copy } from '@phosphor-icons/react'
import { useToast } from '../../contexts/ToastContext'
export default function TreeRowActions({ name, onOpen, onRefresh }) {
  const [refreshing, setRefreshing] = useState(false)
  const { showToast } = useToast()
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : '刷新失败')
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <div className="tree-quick-actions">
      <button type="button" title={`打开 ${name}`} aria-label={`打开 ${name}`} onClick={onOpen}>
        <ArrowSquareOut />
      </button>
      <button
        type="button"
        title={`刷新 ${name}`}
        aria-label={`刷新 ${name}`}
        disabled={refreshing}
        onClick={() => void refresh()}
      >
        <ArrowsClockwise className={refreshing ? 'database-load-spinner' : ''} />
      </button>
      <button
        type="button"
        title={`复制名称 ${name}`}
        aria-label={`复制名称 ${name}`}
        onClick={() => void navigator.clipboard.writeText(name).catch(() => showToast('error', '复制失败'))}
      >
        <Copy />
      </button>
    </div>
  )
}
