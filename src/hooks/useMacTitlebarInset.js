import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export function useMacTitlebarInset(isMacOS) {
  const hasOverlay = isMacOS && isTauri()
  const [fullscreen, setFullscreen] = useState(false)

  useEffect(() => {
    if (!hasOverlay) return

    const appWindow = getCurrentWindow()
    let requestId = 0
    let timer

    const syncFullscreen = async () => {
      const id = ++requestId
      try {
        const current = await appWindow.isFullscreen()
        if (id === requestId) setFullscreen(current)
      } catch {
        // 窗口状态暂时不可用时保留上一次的间距。
      }
    }

    const handleResize = () => {
      // macOS 全屏动画开始时可能仍返回旧状态，尺寸稳定后再同步一次。
      if (!timer) syncFullscreen()
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        syncFullscreen()
      }, 250)
    }

    syncFullscreen()
    window.addEventListener('resize', handleResize)
    window.addEventListener('focus', syncFullscreen)
    return () => {
      requestId++
      clearTimeout(timer)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('focus', syncFullscreen)
    }
  }, [hasOverlay])

  return hasOverlay && !fullscreen
}
