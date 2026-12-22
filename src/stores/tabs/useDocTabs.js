import { isTauri } from '@tauri-apps/api/core'
import { getPreference } from '../usePreferences'
import { create } from 'zustand'
import { useTabStore } from '../useTabStore'
import {
  library,
  readDocuments,
  removeDocument,
  writeDocument,
  loadDocument,
  saveOption,
  metadata
} from '../../components/doc/document-storage'
const generations = new Map()
let hydration
const checkpoint = (doc, label) => {
  if (doc.kind && !['markdown', 'code'].includes(doc.kind)) return []
  if (doc.revisions?.[0]?.content === doc.content) return doc.revisions
  const revisions = [
    { id: crypto.randomUUID(), createdAt: Date.now(), content: doc.content, label },
    ...(doc.revisions || [])
  ]
  let chars = 0
  return revisions.filter((revision, index) => {
    chars += revision.content.length
    return index < getPreference('docVersions') && (index === 0 || chars < 10_000_000)
  })
}
const timers = new Map()
const pending = new Map()
function enqueue(id, fn) {
  const task = (pending.get(id) || Promise.resolve()).catch(() => {}).then(fn)
  pending.set(id, task)
  const done = () => {
    if (pending.get(id) === task) pending.delete(id)
  }
  task.then(done, done)
  return task
}
function persist(doc, delay = 0, metaOnly = false) {
  const onlyMeta =
    metaOnly &&
    !pending.has(doc.id) &&
    !timers.has(doc.id) &&
    useDocTabsStore.getState().draftStatus[doc.id] !== 'error'
  clearTimeout(timers.get(doc.id))
  const generation = (generations.get(doc.id) || 0) + 1
  generations.set(doc.id, generation)
  useDocTabsStore.setState((state) => ({ draftStatus: { ...state.draftStatus, [doc.id]: 'saving' } }))
  const save = () => {
    timers.delete(doc.id)
    void enqueue(doc.id, () => writeDocument(doc, onlyMeta))
      .then(() => {
        if (generations.get(doc.id) !== generation) return
        useDocTabsStore.setState((state) => ({ draftStatus: { ...state.draftStatus, [doc.id]: 'saved' } }))
      })
      .catch((error) => {
        if (generations.get(doc.id) !== generation) return
        useDocTabsStore.setState((state) => ({
          draftStatus: { ...state.draftStatus, [doc.id]: 'error' },
          storageError:
            '草稿未保存：' + (error instanceof Error ? error.message : String(error)) + '。请立即保存到文件。'
        }))
      })
  }
  if (delay) timers.set(doc.id, setTimeout(save, delay))
  else save()
}
// Reserve each affected document queue while SQLite commits the entire batch.
function persistBatch(items) {
  const ids = items.map((d) => d.id)
  const status = (value) => Object.fromEntries(ids.map((id) => [id, value]))
  const previous = new Map(useDocTabsStore.getState().documents.map((d) => [d.id, d]))
  const job = library('metadata', { items: items.map(metadata) })
  ids.forEach((id) => pending.set(id, job))
  useDocTabsStore.setState((s) => ({ draftStatus: { ...s.draftStatus, ...status('saving') } }))
  const settle = (error) => {
    const current = new Set(ids.filter((id) => pending.get(id) === job && !timers.has(id)))
    for (const id of ids) if (pending.get(id) === job) pending.delete(id)
    const rollback = (list) => list.map((d) => (current.has(d.id) ? previous.get(d.id) : d))
    useDocTabsStore.setState((s) => {
      const draftStatus = { ...s.draftStatus }
      for (const id of current) draftStatus[id] = 'saved'
      return error
        ? {
            draftStatus,
            documents: rollback(s.documents),
            docTabs: rollback(s.docTabs),
            storageError: error.message
          }
        : { draftStatus }
    })
  }
  job.then(() => settle(), settle)
}
function editDoc(id, edit) {
  const state = useDocTabsStore.getState()
  const doc = state.documents.find((item) => item.id === id)
  if (!doc) return
  const next = { ...edit(doc), updatedAt: Date.now() }
  useDocTabsStore.setState({
    documents: state.documents.map((item) => (item.id === id ? next : item)),
    docTabs: state.docTabs.map((item) => (item.id === id ? next : item))
  })
  persist(next, 300)
}
export const useDocTabsStore = create((set, get) => ({
  docTabs: [],
  options: { folders: [] },
  view: 'home',
  query: '',
  setOption: (key, value) => {
    set((s) => ({ options: { ...s.options, [key]: value } }))
    return enqueue('library-settings', () => saveOption(key, value)).catch((e) =>
      set({ storageError: e.message })
    )
  },
  patch: (ids, change) => {
    const keys = new Set(ids)
    const updates = new Map()
    const batch = []
    for (const d of get().documents) {
      if (!keys.has(d.id)) continue
      const next = { ...d, ...(typeof change === 'function' ? change(d) : change) }
      updates.set(d.id, next)
      if (
        keys.size > 1 &&
        isTauri() &&
        !pending.has(d.id) &&
        !timers.has(d.id) &&
        get().draftStatus[d.id] !== 'error'
      )
        batch.push(next)
      else persist(next, 0, true)
    }
    if (batch.length) persistBatch(batch)
    const replace = (list) => list.map((d) => updates.get(d.id) || d)
    set((s) => ({ documents: replace(s.documents), docTabs: replace(s.docTabs) }))
  },
  moveToTrash: (ids) => {
    get().patch(ids, { trashedAt: Date.now() })
    for (const id of ids)
      if (get().docTabs.some((t) => t.id === id)) {
        if (useTabStore.getState().pinnedTabIds.has(id)) useTabStore.getState().togglePinTab(id)
        get().closeDocTab(id)
      }
  },
  full: async (id) => {
    const d = get().documents.find((t) => t.id === id)
    if (!d || d.content !== undefined) return d
    const loaded = await loadDocument(d)
    const current = get().documents.find((t) => t.id === id)
    if (!current || current.content !== undefined) return current
    const next = { ...loaded, ...current }
    set((s) => ({ documents: s.documents.map((t) => (t.id === id ? next : t)) }))
    return next
  },
  library: (view = 'home', query = '') => {
    const id = 'nx-library'
    set((s) => ({
      view,
      query,
      docTabs: s.docTabs.some((t) => t.id === id)
        ? s.docTabs
        : [...s.docTabs, { id, kind: 'library', title: '文档管理' }]
    }))
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'doc' })
  },
  documents: [],
  activeDocId: null,
  hydrated: false,
  storageError: '',
  draftStatus: {},
  hydrate: () => {
    if (!hydration)
      hydration = readDocuments()
        .then(({ docs: documents, options }) => {
          const merged = new Map(documents.map((doc) => [doc.id, doc]))
          get().documents.forEach((doc) => merged.set(doc.id, doc))
          set({ documents: [...merged.values()], options: { folders: [], ...options }, hydrated: true })
        })
        .catch((error) => {
          set({
            hydrated: true,
            storageError: '无法恢复文档库：' + (error instanceof Error ? error.message : String(error))
          })
          hydration = undefined
        })
    return hydration
  },
  openWorkspace: () => get().library(),
  importFile: async (input) => {
    const doc = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      savedContent: input.content,
      revisions: []
    }
    await writeDocument(doc)
    set((s) => ({ documents: [...s.documents, isTauri() ? metadata(doc) : doc] }))
  },
  openDocTab: (input) => {
    const existing = input.filePath
      ? get().documents.find((item) => item.filePath === input.filePath)
      : undefined
    const id = existing?.id || crypto.randomUUID()
    const doc = {
      createdAt: Date.now(),
      ...existing,
      ...input,
      trashedAt: null,
      lastOpened: Date.now(),
      id,
      updatedAt: Date.now(),
      savedContent: input.filePath ? input.content : undefined,
      revisions: existing ? checkpoint(existing, '重新打开前') : []
    }
    set((state) => ({
      documents: [...state.documents.filter((item) => item.id !== id), doc],
      docTabs: [...state.docTabs.filter((item) => item.id !== id), doc],
      activeDocId: id
    }))
    persist(doc)
    useTabStore.getState().activateWorkspaceTab({ id, kind: 'doc' })
    return id
  },
  reopenDoc: async (id, line) => {
    if (id === 'nx-library') return get().library()
    try {
      const doc = await get().full(id)
      if (!doc || doc.trashedAt) return
      const next = { ...doc, lastOpened: Date.now(), jump: line ? { line, time: Date.now() } : undefined }
      set((s) => ({
        documents: s.documents.map((d) => (d.id === id ? next : d)),
        docTabs: [...s.docTabs.filter((t) => t.id !== id), next]
      }))
      if (!get().draftStatus[id] || get().draftStatus[id] === 'saved') {
        const { jump, ...clean } = next
        persist(clean, 0, true)
      }
      useTabStore.getState().activateWorkspaceTab({ id, kind: 'doc' })
    } catch (e) {
      set({ storageError: e.message })
    }
  },
  releaseClosed: (remaining) => {
    if (!isTauri()) return
    const keep = new Set(remaining.map((d) => d.id))
    set((s) => ({
      documents: s.documents.map((d) =>
        d.content !== undefined && !keep.has(d.id) && s.draftStatus[d.id] === 'saved' ? metadata(d) : d
      )
    }))
  },
  closeDocTab: (id) => useTabStore.getState().closeWithFallback('doc', id),
  updateDocContent: (id, content) =>
    editDoc(id, (doc) => ({
      ...doc,
      content,
      revisions:
        content !== doc.content && Date.now() - (doc.revisions?.[0]?.createdAt || 0) > 300_000
          ? checkpoint(doc, '自动版本')
          : doc.revisions
    })),
  renameDoc: (id, title) => editDoc(id, (doc) => ({ ...doc, title: title.trim() || '未命名文档' })),
  markDocSaved: (id, content, filePath, fileVersion) =>
    editDoc(id, (doc) => ({
      ...doc,
      savedContent: content,
      filePath,
      fileVersion,
      fileToken: doc.filePath === filePath ? doc.fileToken : undefined,
      fileName: filePath.split(/[\\/]/).pop(),
      fileSize: new Blob([content]).size,
      title:
        filePath
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.(md|markdown|txt)$/i, '') || doc.title,
      revisions: checkpoint({ ...doc, content }, '保存到文件')
    })),
  checkpointDoc: (id, label = '手动版本') =>
    editDoc(id, (doc) => ({ ...doc, revisions: checkpoint(doc, label) })),
  restoreRevision: (id, revisionId) =>
    editDoc(id, (doc) => {
      const revision = doc.revisions?.find((item) => item.id === revisionId)
      return revision ? { ...doc, content: revision.content, revisions: checkpoint(doc, '恢复前备份') } : doc
    }),
  deleteDoc: async (id) => {
    clearTimeout(timers.get(id))
    await enqueue(id, () => removeDocument(id))
    generations.delete(id)
    if (useTabStore.getState().pinnedTabIds.has(id)) useTabStore.getState().togglePinTab(id)
    if (get().docTabs.some((doc) => doc.id === id)) useTabStore.getState().closeWithFallback('doc', id)
    set((state) => {
      const draftStatus = { ...state.draftStatus }
      delete draftStatus[id]
      return { documents: state.documents.filter((doc) => doc.id !== id), draftStatus }
    })
  }
}))
