import { useLayoutEffect, useRef } from 'react'

// 命令只发给当前可见的工作区，避免对后台标签执行写操作。
export function useCommands(active, handlers) {
  const ref = useRef(handlers)
  ref.current = handlers
  useLayoutEffect(() => {
    if (!active) return
    const receive = (event) => {
      const command = ref.current[event.detail.name]
      if (!command || event.defaultPrevented) return
      event.preventDefault()
      try {
        event.detail.result = command(event.detail.value)
      } catch (cause) {
        event.detail.result = Promise.reject(cause)
      }
    }
    window.addEventListener('nexora-command', receive)
    return () => window.removeEventListener('nexora-command', receive)
  }, [active])
}
export function invokeCommand(name, value) {
  const detail = { name, value }
  const event = new CustomEvent('nexora-command', { cancelable: true, detail })
  window.dispatchEvent(event)
  if (!event.defaultPrevented) throw Error('当前页面无法使用此操作')
  return detail.result
}
