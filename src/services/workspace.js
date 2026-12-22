import { invoke, isTauri } from '@tauri-apps/api/core'
import { version } from '../../package.json'

export async function getWorkspaceInfo() {
  if (!isTauri()) return null
  return invoke('workspace_info')
}

export async function getAppInfo() {
  const info = await getWorkspaceInfo().catch(() => null)
  return { name: 'Nexora', version: info?.version || version, platform: info?.platform || 'web' }
}
