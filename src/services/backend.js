import { isTauri } from '@tauri-apps/api/core'
import { mockBackend } from './mock/index.js'
import { realBackend } from './api/index.js'

// 桌面默认使用 Rust，浏览器默认使用模拟服务。显式配置优先，失败不重放。
const override = import.meta.env.VITE_USE_MOCK
export const isMock = override === 'true' || (override !== 'false' && !isTauri())
export const backend = isMock ? mockBackend : realBackend
