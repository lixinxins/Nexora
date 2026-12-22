import { action, request } from './client.js'

export const documents = {
  open: () => action('documents_open'),
  preview: (assetId) => action('documents_preview', { assetId })
}

export const markdown = {
  open: documents.open,
  storeImage: url => action('markdown_store_image',{url}),
  save: (input) => action('markdown_save', input),
  export: (input) => action('markdown_export', input),
  readImage: (filePath, source) => request('markdown_read_image', { filePath, source })
}

export async function exportWriter(name) {
  const { token, canceled } = await request('export_chunk', { op: 'begin', name })
  if (canceled) throw new DOMException('已取消导出', 'AbortError')
  return {
    write: content => request('export_chunk', { op: 'write', token, content }),
    close: () => request('export_chunk', { op: 'commit', token }),
    abort: () => request('export_chunk', { op: 'abort', token })
  }
}
export const saveTextFile = (input) => action('save_text_file', input)
export const openPath = (path) => request('open_path', { path })
export const showItemInFolder = (path) => request('show_item_in_folder', { path })
