import { LibraryNav } from './LibraryNav'
import { Star, PushPin } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import SidebarMenu from '../sidebar/SidebarMenu'
import { action, divider, dangerous, copy } from '../sidebar-menu/actions'
import { Copy } from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, FolderOpen, PencilSimple, Trash } from '@phosphor-icons/react'
import { useDocTabsStore } from '../../stores/tabs/useDocTabs'
import { useDialogStore } from '../../stores/useDialogStore'
import { useTabStore } from '../../stores/useTabStore'
import { useSidebarStore } from '../../stores/useSidebarStore'
import { useToast } from '../../contexts/ToastContext'
import { useConfirmDialog } from '../ConfirmDialog'
import { useInputDialog } from '../InputDialog'
import { documentAccept, documentKindLabels } from '@/shared/document-files'
import DocumentIcon from './DocumentIcon'
import { readBrowserDocument } from './document-import'
import { useGlobalCloseMenu } from '../../hooks/useGlobalCloseMenu'
import SearchHighlight from '../sidebar/SearchHighlight'
export default function DocumentSidebarSection({ search }) {
  const documents = useDocTabsStore((state) => state.documents)
  const hydrated = useDocTabsStore((state) => state.hydrated)
  const storageError = useDocTabsStore((state) => state.storageError)
  const activeDocId = useDocTabsStore((state) => state.activeDocId)
  const activeWorkspace = useTabStore((state) => state.activeWorkspace)
  const [removingId, setRemovingId] = useState(null)
  const actionDialogOpen = useDialogStore((s) => s.documentPicker)
  const setActionDialogOpen = useDialogStore((s) => s.actions.setDocumentPicker)
  const [contextMenu, setContextMenu] = useState(null)
  const activeRow = useRef(null)
  const fileInput = useRef(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const { showInputDialog, inputDialog } = useInputDialog()
  const { showToast } = useToast()
  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  useGlobalCloseMenu(!!contextMenu, closeContextMenu, '.sidebar-document-context-menu')
  const visibleDocuments = useMemo(
    () =>
      documents
        .filter((doc) => !doc.trashedAt)
        .filter(
          (doc) =>
            !search ||
            doc.title.toLowerCase().includes(search) ||
            doc.filePath?.toLowerCase().includes(search)
        )
        .sort(
          (a, b) =>
            Number(!!b.pinned) - Number(!!a.pinned) ||
            (b.lastOpened || b.updatedAt) - (a.lastOpened || a.updatedAt)
        )
        .slice(0, search ? 100 : 10),
    [documents, search]
  )
  useEffect(() => {
    void useDocTabsStore.getState().hydrate()
  }, [])
  useEffect(() => {
    if (!actionDialogOpen) return
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setActionDialogOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [actionDialogOpen])
  useEffect(() => {
    if (activeWorkspace !== 'doc') return
    const frame = requestAnimationFrame(() => activeRow.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [activeWorkspace, activeDocId])
  const openDocuments = async () => {
    setActionDialogOpen(false)
    if (!backend.documents && !backend.markdown) {
      fileInput.current?.click()
      return
    }
    try {
      await useDocTabsStore.getState().hydrate()
      if (useTabStore.getState().activeSection !== 'doc') return
      const result = await (backend.documents || backend.markdown).open()
      if (!result.success) {
        if (!result.canceled) showToast('error', result.message || '打开文档失败')
        return
      }
      for (const file of result.files) {
        if (useTabStore.getState().activeSection !== 'doc') return
        const current = await useDocTabsStore
          .getState()
          .full(useDocTabsStore.getState().documents.find((doc) => doc.filePath === file.filePath)?.id)
        if (
          current &&
          current.content !== current.savedContent &&
          !(await confirm({
            title: '重新打开文档',
            message: `“${current.title}”有未保存的修改，是否载入磁盘内容？`,
            detail: '当前内容会先保存为历史版本。',
            confirmLabel: '载入文件'
          }))
        )
          continue
        const { view, options, openDocTab } = useDocTabsStore.getState()
        const folder = current?.folder || (options.folders.some((f) => f.id === view) ? view : '')
        openDocTab({ ...file, folder, connectionName: '', databaseName: '' })
      }
      if ('errors' in result && Array.isArray(result.errors) && result.errors.length)
        showToast('error', result.errors.join('；'))
      useSidebarStore.getState().actions.setSearch('')
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : '打开文档失败')
    }
  }
  useEffect(() => {
    window.addEventListener('nx-open-documents', openDocuments)
    return () => window.removeEventListener('nx-open-documents', openDocuments)
  })
  const importSelectedFiles = async (files) => {
    await useDocTabsStore.getState().hydrate()
    const errors = []
    for (const file of files) {
      try {
        const doc = await readBrowserDocument(file)
        if (useTabStore.getState().activeSection !== 'doc') return
        useDocTabsStore.getState().openDocTab(doc)
      } catch (error) {
        errors.push(file.name + '：' + (error instanceof Error ? error.message : '打开失败'))
      }
    }
    if (errors.length) showToast('error', errors.join('；'))
    useSidebarStore.getState().actions.setSearch('')
  }
  const removeDocument = async (doc) => {
    setContextMenu(null)
    if (removingId) return
    setRemovingId(doc.id)
    try {
      if (
        await confirm({
          title: '移至回收站',
          message: '将“' + doc.title + '”移至文档回收站？',
          detail: '可以恢复，磁盘原文件不受影响。',
          confirmLabel: '移至回收站'
        })
      )
        await useDocTabsStore.getState().moveToTrash([doc.id])
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : '移除文档失败')
    } finally {
      setRemovingId(null)
    }
  }
  const renameDocument = async (doc) => {
    setContextMenu(null)
    const title = await showInputDialog({
      title: '重命名文档',
      message: '修改文档列表中显示的名称。',
      defaultValue: doc.title,
      placeholder: '输入文档名称',
      confirmLabel: '保存'
    })
    if (title) useDocTabsStore.getState().renameDoc(doc.id, title)
  }
  const target = documents.find((item) => item.id === contextMenu?.docId)
  const commands = target
    ? [
        action('open', '打开文档', ArrowRight, () => useDocTabsStore.getState().reopenDoc(target.id)),
        action('favorite', target.favorite ? '取消收藏' : '收藏', Star, () =>
          useDocTabsStore.getState().patch([target.id], { favorite: !target.favorite })
        ),
        action('pin', target.pinned ? '取消置顶' : '置顶', PushPin, () =>
          useDocTabsStore.getState().patch([target.id], { pinned: !target.pinned })
        ),
        action('copy', '复制文档名称', Copy, () => copy(target.title, { showToast })),
        action('rename', '重命名文档', PencilSimple, () => renameDocument(target)),
        action('location', '在文件夹中显示', FolderOpen, () => backend.showItemInFolder(target.filePath), {
          reason: !target.filePath
            ? '该文档没有本地路径'
            : backend.showItemInFolder
              ? null
              : '模拟模式不访问本地文件夹'
        }),
        divider('delete'),
        action('delete', '移至回收站', Trash, () => removeDocument(target), {
          ...dangerous,
          reason: removingId ? '正在移除文档' : null
        })
      ]
    : []
  return (
    <section className="sidebar-document-section" aria-label="文档列表">
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={documentAccept}
        hidden
        onChange={(event) => {
          void importSelectedFiles([...(event.target.files || [])])
          event.currentTarget.value = ''
        }}
      />
      <LibraryNav
        search={search}
        openFiles={openDocuments}
        picker={actionDialogOpen}
        closePicker={() => setActionDialogOpen(false)}
      />
      {storageError && (
        <p className="sidebar-document-error" role="alert">
          {storageError}
        </p>
      )}
      {!hydrated && <p className="sidebar-document-empty">正在加载文档…</p>}
      {visibleDocuments.length > 0 && (
        <div className="explorer-group explorer-group-items">
          {visibleDocuments.map((doc) => {
            const selected = activeWorkspace === 'doc' && activeDocId === doc.id
            return (
              <div
                key={doc.id}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('nx-docs', doc.id)}
                data-kind={doc.kind || 'markdown'}
                ref={selected ? activeRow : undefined}
                className={
                  'sidebar-document-row' +
                  ((contextMenu ? contextMenu.docId === doc.id : selected) ? ' selected' : '')
                }
                onContextMenu={(event) => {
                  event.preventDefault()
                  setContextMenu({
                    docId: doc.id,
                    x: event.clientX,
                    y: event.clientY
                  })
                }}
              >
                <button
                  type="button"
                  className="sidebar-document-open"
                  aria-current={selected ? 'page' : undefined}
                  title={doc.filePath || doc.title}
                  onClick={() => useDocTabsStore.getState().reopenDoc(doc.id)}
                >
                  <DocumentIcon kind={doc.kind} />
                  <span>
                    <strong>
                      <SearchHighlight text={doc.title} />
                    </strong>
                    <small>
                      {doc.kind && doc.kind !== 'markdown'
                        ? documentKindLabels[doc.kind]
                        : doc.filePath
                          ? '文件'
                          : '草稿'}
                      {doc.updatedAt
                        ? ' · ' +
                          new Date(doc.updatedAt).toLocaleString('zh-CN', {
                            month: '2-digit',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit'
                          })
                        : ''}
                    </small>
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      )}
      {hydrated && !visibleDocuments.length && (
        <p className="sidebar-document-empty">{search ? '没有匹配的文档' : '暂无文档，点击 + 打开或新建'}</p>
      )}
      {target && (
        <SidebarMenu
          menu={contextMenu}
          commands={commands}
          className="sidebar-document-context-menu"
          onRun={async (command) => {
            closeContextMenu()
            try {
              await command.execute()
            } catch (error) {
              showToast('error', error.message)
            }
          }}
        />
      )}
      {confirmDialog}
      {inputDialog}
    </section>
  )
}
