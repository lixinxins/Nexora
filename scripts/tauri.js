import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// IDE 可能没有加载 shell 配置。保留用户的工具链优先级，补齐 Cargo 和 Opus 所需的 CMake。
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin')
const localCmake = fileURLToPath(new URL('../.tools.local/cmake/data/bin/', import.meta.url))
const macBins = process.platform === 'darwin'
  ? ['/opt/homebrew/bin', '/usr/local/bin', '/Applications/CMake.app/Contents/bin']
  : []
process.env.PATH = [process.env.PATH, cargoBin, localCmake, ...macBins].filter(Boolean).join(delimiter)

await import('@tauri-apps/cli/tauri.js')
