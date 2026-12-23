import { usePreferences } from '../../stores/usePreferences.js'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { invalidateCachePrefix } from '../../utils/request-cache.js'

// Rust 命令统一接收 input 对象。流式命令另外接收 onEvent: Channel。
export async function request(command, input = {}, onEvent) {
  if (!isTauri()) throw new Error('真实服务需要在 Nexora 桌面端运行')
  const args = { input }
  if (!['rdp_input', 'ssh_write', 'ssh_resize', 'tables_read_cells', 'queries_fetch_more', 'export_chunk'].includes(command) ||
      (command === 'export_chunk' && input.op === 'begin')) {
    const { values, overrides } = usePreferences.getState()
    const keys = ['poolMax','poolGlobalMax','poolWait','poolIdle','poolLifetime',
      'connectTimeout','idleTimeout','keepAlive','reconnect','sshAlive','downloadDir',
      'concurrency','overwriteConfirm','rdpResolution','rdpScale','rdpClipboard','rdpFullscreen',
      'docDir','imageDir','updateUrl','historyDays']
    args.input = { ...input, runtime: { values: Object.fromEntries(keys.map(k => [k,values[k]])), overrides } }
  }
  try {
    if (onEvent) args.onEvent = new Channel(onEvent)
    return await invoke(command, args)
  } catch (cause) {
    const message = typeof cause === 'string' ? cause : cause?.message
    const error = new Error(message || '后台请求失败：' + command)
    error.code = cause?.code || 'IPC_ERROR'
    error.command = command
    throw error
  }
}

// 读取接口直接返回数据，操作接口保留业务失败、取消、冲突等具体结果。
export async function action(command, input, onEvent) {
  try {
    const result = await request(command, input, onEvent)
    if (typeof result?.success !== 'boolean') {
      return { success: false, code: 'INVALID_RESPONSE', message: '后台返回格式异常：' + command }
    }
    return result
  } catch (error) {
    return { success: false, code: error.code || 'IPC_ERROR', message: error.message }
  }
}

export function invalidateData() {
  invalidateCachePrefix('db-meta:')
  invalidateCachePrefix('table-data:')
}

export async function change(command, input) {
  const result = await action(command, input)
  if ((result.success || result.partial) && !result.canceled) invalidateData()
  return result
}

// UI 订阅时同步获得清理函数，原生 Channel 随发起请求创建。
export function listeners() {
  const callbacks = new Set()
  return {
    subscribe(callback) {
      callbacks.add(callback)
      return () => callbacks.delete(callback)
    },
    emit(data) {
      for (const callback of callbacks) callback(data)
    }
  }
}
