import { useLayoutEffect } from 'react'
import { applyInterfaceLanguage, stopInterfaceLanguage } from '../i18n/interface-language'
import { usePreference } from '../stores/usePreferences'

const accents = { blue: '#2149e0', teal: '#007d77', violet: '#7742bf', indigo: '#4947ba' }
export function useInterfacePreferences() {
  const theme = usePreference('theme')
  const language = usePreference('language')
  const accent = usePreference('accent')
  const scale = usePreference('scale')
  const font = usePreference('font')
  const size = usePreference('uiSize')
  const icon = usePreference('railIconSize')
  const motion = usePreference('motion')
  useLayoutEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      root.dataset.theme = theme === 'system' ? (media.matches ? 'classic' : 'light') : theme
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.accent = accent
    root.dataset.motion = motion ? 'on' : 'off'
    root.style.setProperty('--pref-accent', accents[accent])
    root.style.setProperty('--pref-ui-size', size + 'px')
    root.style.setProperty('--pref-nav-size', icon + 'px')
    root.style.fontFamily = font === 'system' ? '' : '"' + font + '", system-ui, sans-serif'
    const resize = () => {
      const zoom = Math.min(scale / 100, window.innerWidth / 900, window.innerHeight / 600)
      root.style.zoom = String(zoom)
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [accent, font, icon, motion, scale, size])
  useLayoutEffect(() => {
    applyInterfaceLanguage(language)
    return stopInterfaceLanguage
  }, [language])
}
