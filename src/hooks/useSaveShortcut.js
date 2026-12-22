import { useEffect, useRef } from 'react'
import { getPreference, shortcutValue } from '../stores/usePreferences'
import { hasOpenOverlay } from '../stores/useOverlayStore'

export function useSaveShortcut(active, save) {
  const handler = useRef(save)
  handler.current = save
  useEffect(() => {
    if (!active) return
    const keydown = (event) => {
      if (
        event.defaultPrevented ||
        shortcutValue(event) !== getPreference('keySave') ||
        hasOpenOverlay()
      )
        return
      event.preventDefault()
      if (!event.repeat) handler.current()
    }
    window.addEventListener('keydown', keydown, true)
    return () => window.removeEventListener('keydown', keydown, true)
  }, [active])
}
