import { useCallback, useEffect, useRef, useState } from 'react'
import { backend } from '@/services/backend'
import { useToast } from '../../contexts/ToastContext'

export function usePlanPreview(tools) {
  const { showToast } = useToast()
  const [progress, setProgress] = useState(null)
  const current = useRef(null)

  const cancel = useCallback(async () => {
    const task = current.current
    if (!task || task.cancelling) return
    task.cancelling = true
    setProgress((previous) => ({ ...previous, cancelling: true, message: '正在取消预览…' }))
    try {
      // 预览和取消在不同的后台线程执行，立即取消时任务可能还未登记。
      for (let attempt = 0; attempt < 8; attempt++) {
        if (current.current !== task) return
        const result = await backend.transfer.cancel(task.id)
        if (current.current !== task) return
        if (!result.success) throw Error(result.message || '取消请求失败')
        if (result.accepted) {
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw Error('后台未确认取消，请重试')
    } catch (error) {
      if (current.current !== task) return
      task.cancelling = false
      setProgress(task.latest)
      showToast('error', error.message)
    }
  }, [showToast])

  const running = !!progress
  useEffect(() => {
    if (!tools.active || !running) return
    const keydown = (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      void cancel()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [tools.active, running, cancel])

  async function start(input) {
    if (current.current) return null
    const task = { id: crypto.randomUUID(), latest: { message: '正在提交预检查请求' } }
    current.current = task
    setProgress(task.latest)
    tools.onBusyChange(true)
    const report = (event) => {
      if (current.current !== task) return
      task.latest = event
      if (task.cancelling) return
      if (input.mode !== 'transfer') return setProgress(event)
      // 同一帧只展示最后一条进度，取消检查仍在后端逐表执行。
      if (task.frame == null) {
        task.frame = requestAnimationFrame(() => {
          task.frame = null
          if (current.current === task && !task.cancelling) setProgress(task.latest)
        })
      }
    }
    try {
      const request = input.op === 'plan' ? backend.tools.results : backend.tools.preview
      // 等待后台释放当前任务，避免重复发起预览。
      const result = await request({ ...input, taskId: task.id }, report)
      if (task.cancelling || result?.canceled) return null
      return result
    } catch (error) {
      if (!task.cancelling) throw error
      return null
    } finally {
      if (task.frame != null) cancelAnimationFrame(task.frame)
      current.current = null
      setProgress(null)
      tools.onBusyChange(false)
      if (task.cancelling) showToast('info', '已取消预览，配置已保留')
    }
  }

  return { progress, start, cancel }
}
