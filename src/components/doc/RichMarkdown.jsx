import { useEffect, useRef } from 'react'
import Editor from '@toast-ui/editor'
import '@toast-ui/editor/dist/i18n/zh-cn'
import '@toast-ui/editor/dist/toastui-editor.css'
import '@toast-ui/editor/dist/theme/toastui-editor-dark.css'
import { useDocTabsStore } from '../../stores/tabs/useDocTabs'

// Keep the original source until an actual user edit. Mode switches must not normalize Markdown.
export default function RichMarkdown({ tab }) {
  const host = useRef(null),
    editor = useRef(null),
    last = useRef(tab.content)
  useEffect(() => {
    const instance = new Editor({
      el: host.current,
      height: '100%',
      initialValue: tab.content,
      initialEditType: 'wysiwyg',
      hideModeSwitch: true,
      language: 'zh-CN',
      usageStatistics: false,
      autofocus: false,
      theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
    })
    editor.current = instance
    const update = () => {
      const value = instance.getMarkdown()
      if (last.current !== value) {
        last.current = value
        useDocTabsStore.getState().updateDocContent(tab.id, value)
      }
    }
    instance.on('change', update)
    return () => {
      instance.off('change')
      instance.destroy()
      editor.current = null
    }
  }, [tab.id])
  useEffect(() => {
    if (last.current !== tab.content) {
      last.current = tab.content
      editor.current?.setMarkdown(tab.content, false)
    }
  }, [tab.content])
  return <div className="ld-rich" ref={host} />
}
