import { documentFormat } from '@/shared/document-files'
export async function readBrowserDocument(file) {
  const format = documentFormat(file.name)
  if (!format) throw new Error('不支持此文件格式')
  const maxSize = ['markdown', 'code'].includes(format.kind) ? 20 : format.kind === 'docx' ? 50 : 100
  if (file.size > maxSize * 1024 * 1024) throw new Error(`当前平台单个文件不能超过 ${maxSize} MB`)
  return {
    title: format.kind === 'markdown' ? file.name.replace(/\.[^.]+$/, '') : file.name,
    content: ['markdown', 'code'].includes(format.kind) ? (await file.text()).replace(/^\uFEFF/, '') : '',
    kind: format.kind,
    fileName: file.name,
    fileSize: file.size,
    blob: ['markdown', 'code'].includes(format.kind) ? undefined : file,
    connectionName: '',
    databaseName: ''
  }
}
