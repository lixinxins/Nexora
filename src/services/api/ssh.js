import { action, request } from './client.js'

// 每次连接持有独立 Channel，重连后丢弃旧会话的迟到事件。
const channels = new Map()
const subscriptions = new Map()

function subscribe(type) {
  return (sessionId, callback) => {
    const key = type + ':' + sessionId
    const callbacks = subscriptions.get(key) ?? new Set()
    callbacks.add(callback)
    subscriptions.set(key, callbacks)
    return () => {
      callbacks.delete(callback)
      if (!callbacks.size && subscriptions.get(key) === callbacks) subscriptions.delete(key)
    }
  }
}

export const ssh = {
  onStage: subscribe('stage'),
  onOutput: subscribe('output'),
  onClosed: subscribe('closed'),
  onDownloadProgress: subscribe('downloadProgress'),
  onUploadProgress: subscribe('uploadProgress'),
  async connect(input) {
    const { sessionId } = input
    const receive = ({ type, data }) => {
      if (channels.get(sessionId) !== receive) return
      if (type === 'closed') channels.delete(sessionId)
      const callbacks = subscriptions.get(type + ':' + sessionId)
      callbacks?.forEach((callback) => callback(data))
    }
    channels.set(sessionId, receive)
    const result = await action('ssh_connect', input, receive)
    if (!result.success && channels.get(sessionId) === receive) channels.delete(sessionId)
    if (result.success && channels.get(sessionId) !== receive)
      return { success: false, message: 'SSH 会话已关闭' }
    return result
  },
  disconnect(sessionId) {
    channels.delete(sessionId)
    return request('ssh_disconnect', { sessionId })
  },
  write: (sessionId, text) => request('ssh_write', { sessionId, text }),
  resize: (sessionId, rows, cols) => request('ssh_resize', { sessionId, rows, cols }),
  getServerInfo: (sessionId, dynamic = false) => request('ssh_get_server_info', { sessionId, dynamic }),
  fileAction: (sessionId, input) => action('ssh_file_action', { ...input, sessionId }),
  uploadDirectory: (sessionId, remotePath) => action('ssh_upload_directory', { sessionId, remotePath }),
  listFiles: (sessionId, path) => action('ssh_list_files', { sessionId, path }),
  uploadFiles: (sessionId, remotePath) => action('ssh_upload_files', { sessionId, remotePath }),
  uploadFilePath: (sessionId, remotePath, localPath) =>
    action('ssh_upload_file_path', { sessionId, remotePath, localPath }),
  downloadFile: (sessionId, entry) => action('ssh_download_file', { sessionId, entry }),
  openFile: (sessionId, entry) => action('ssh_open_file', { sessionId, entry }),
  cancelFileTransfer: (sessionId, direction) => action('ssh_cancel_file_transfer', { sessionId, direction }),
  deleteFile: (sessionId, entry) => action('ssh_delete_file', { sessionId, entry }),
  renameFile: (sessionId, entry, newName) => action('ssh_rename_file', { sessionId, entry, newName })
}
