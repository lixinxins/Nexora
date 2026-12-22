let database
function openDatabase() {
  if (!database)
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('nexora-markdown', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('documents', { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => {
        database = undefined
        reject(request.error)
      }
      request.onblocked = () => {
        database = undefined
        reject(new Error('文档库被其他窗口占用，请关闭旧窗口后重试'))
      }
    })
  return database
}
async function legacyRead() {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction('documents').objectStore('documents').getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function legacyWrite(document) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('documents', 'readwrite')
    transaction.objectStore('documents').put(document)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error || new Error('草稿保存已中止'))
  })
}
async function legacyRemove(id) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('documents', 'readwrite')
    transaction.objectStore('documents').delete(id)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error || new Error('草稿移除已中止'))
  })
}

import { isTauri } from '@tauri-apps/api/core'
import { request } from '../../services/api/client'
export const library = (op, args = {}) => request('document_library', { op, ...args })
export function metadata(doc) {
  const { content, savedContent, revisions, blob, jump, ...meta } = doc
  if (content !== undefined) {
    meta.dirty = doc.filePath ? content !== savedContent : !!content
    meta.versionCount = revisions?.length || 0
    meta.chars = content.length
  }
  return meta
}
function payload(doc) {
  const { content, savedContent, revisions } = doc
  return {
    id: doc.id,
    meta: metadata(doc),
    body: content === undefined ? undefined : { content, savedContent, revisions }
  }
}
export async function readDocuments() {
  if (!isTauri())
    return { docs: await legacyRead(), options: JSON.parse(localStorage.getItem('nx.library') || '{}') }
  let data = await library('list')
  if (!data.options.migrated) {
    const db = await openDatabase()
    const get = (key) =>
      new Promise((resolve, reject) => {
        const table = db.transaction('documents').objectStore('documents')
        const request = key === undefined ? table.getAllKeys() : table.get(key)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const pending = []
    const keys = await get()
    for (const key of keys) {
      const doc = await get(key)
      if (!doc || doc.blob) continue
      pending.push(doc.id)
      await library('import', payload(doc))
    }
    data = await library('list')
    const ids = new Set(data.docs.map((d) => d.id))
    if (pending.some((id) => !ids.has(id))) throw Error('迁移校验未通过，已保留原始文档')
    await saveOption('migrated', true)
  }
  return data
}
export async function loadDocument(doc) {
  if (!doc || doc.content !== undefined || !isTauri()) return doc
  return { ...doc, content: '', revisions: [], ...(await library('read', { id: doc.id })) }
}
export const writeDocument = (doc, metaOnly = false) =>
  isTauri()
    ? library('write', metaOnly ? { id: doc.id, meta: metadata(doc) } : payload(doc))
    : legacyWrite(doc)
export const removeDocument = (id) => (isTauri() ? library('remove', { id }) : legacyRemove(id))
export async function saveOption(key, value) {
  if (isTauri()) return library('setting', { key, value })
  localStorage.setItem(
    'nx.library',
    JSON.stringify({ ...JSON.parse(localStorage.getItem('nx.library') || '{}'), [key]: value })
  )
}
export async function searchBodies(query, docs) {
  const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
  if (isTauri()) {
    let matches
    for (const part of terms) {
      const hits = await library('search', { query: part })
      if (!matches) matches = hits
      else for (const id of Object.keys(matches)) if (!hits[id]) delete matches[id]
      if (!Object.keys(matches).length) break
    }
    return matches || {}
  }
  const result = {}
  for (const doc of docs) {
    const lines = doc.content?.split('\n') || []
    if (!terms.every((t) => doc.content?.toLowerCase().includes(t))) continue
    const at = lines.findIndex((line) => line.toLowerCase().includes(terms[0]))
    if (at >= 0) result[doc.id] = { line: at + 1, text: lines[at].slice(0, 140) }
  }
  return result
}
