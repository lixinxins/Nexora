import { invoke } from '@tauri-apps/api/core'
import { action, request } from './client.js'
export const rdp = {
  connect: (sessionId, connectionId, options, receive) =>
    action('rdp_connect', { ...options, sessionId, connectionId }, receive),
  frame: (sessionId) => invoke('rdp_frame', { sessionId }),
  input: (sessionId, events) => request('rdp_input', { sessionId, events }),
  files: (sessionId, op, name) => action('rdp_files', { sessionId, op, name }),
  disconnect: (sessionId) => action('rdp_disconnect', { sessionId })
}
