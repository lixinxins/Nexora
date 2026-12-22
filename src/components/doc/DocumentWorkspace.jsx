import DocumentLibrary from './DocumentLibrary'
import { lazy, Suspense } from 'react'
import MarkdownWorkspace from './MarkdownWorkspace'
const TechnicalWorkspace = lazy(() => import('./TechnicalWorkspace'))
const FilePreviewWorkspace = lazy(() => import('./FilePreviewWorkspace'))
export default function DocumentWorkspace({ tab, active }) {
  if (tab.kind === 'library') return active ? <DocumentLibrary /> : null
  if (!tab.kind || tab.kind === 'markdown') return <MarkdownWorkspace tab={tab} active={active} />
  return (
    <Suspense fallback={active ? <div className="file-preview-loading">正在加载文件预览…</div> : null}>
      {['sheet', 'code', 'large'].includes(tab.kind) ? (
        active ? (
          <TechnicalWorkspace tab={tab} />
        ) : null
      ) : (
        <FilePreviewWorkspace tab={tab} active={active} />
      )}
    </Suspense>
  )
}
