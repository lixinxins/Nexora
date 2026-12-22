const output = new Map(),
  closed = new Map(),
  sessions = new Map()
const subscribe = (map) => (id, fn) => {
  map.set(id, fn)
  return () => {
    if (map.get(id) === fn) map.delete(id)
  }
}
const prompt = 'demo@nexora:~$ '
const disabled = async () => ({ success: false, message: '模拟模式不操作真实文件' })
const commands = {
  help: 'help  pwd  whoami  ls  clear  exit',
  pwd: '/home/demo',
  whoami: 'demo',
  ls: 'README.md',
  clear: '\x1b[2J\x1b[H'
}
let demoText = '# Nexora\n\n此文件只保存在模拟会话内存中。\n'
let revision = 1
export const ssh = {
  onOutput: subscribe(output),
  onClosed: subscribe(closed),
  onDownloadProgress: () => () => {},
  onUploadProgress: () => () => {},
  async connect({ sessionId }) {
    sessions.set(sessionId, '')
    output.get(sessionId)?.('Nexora 模拟终端 · 输入 help 查看示例命令\r\n' + prompt)
    return { success: true }
  },
  async disconnect(id) {
    sessions.delete(id)
  },
  async resize() {},
  async write(id, text) {
    if (!sessions.has(id)) return
    const send = output.get(id)
    let line = sessions.get(id)
    for (const ch of text) {
      if (ch === '\x03') {
        line = ''
        send?.('^C\r\n' + prompt)
      } else if (ch === '\r' || ch === '\n') {
        const cmd = line.trim()
        if (cmd === 'exit') {
          sessions.delete(id)
          closed.get(id)?.()
          return
        }
        const reply = Object.hasOwn(commands, cmd) ? commands[cmd] : cmd ? '仅支持 help 中的模拟命令' : ''
        send?.('\r\n' + (reply ? reply + '\r\n' : '') + prompt)
        line = ''
      } else if (ch === '\x7f' && line) {
        line = line.slice(0, -1)
        send?.('\b \b')
      } else if (ch >= ' ' && ch !== '\x7f') {
        line += ch
        send?.(ch)
      }
    }
    sessions.set(id, line)
  },
  async listFiles() {
    return {
      success: true,
      path: '/home/demo',
      entries: [
        {
          name: 'README.md',
          path: '/home/demo/README.md',
          type: 'file',
          size: new TextEncoder().encode(demoText).length,
          modifiedAt: Date.now()
        }
      ]
    }
  },
  async getServerInfo() {
    return {
      os: 'Linux (模拟)',
      cpuModel: 'Virtual CPU',
      uptime: '1 day',
      load: { load1: 0.2, load5: 0.1, load15: 0.1 },
      memory: { total: 4096, available: 3072, used: 1024 },
      disks: [],
      topProcesses: [],
      dockerContainers: []
    }
  },
  async fileAction(id, request) {
    if (!sessions.has(id) || request.path !== '/home/demo/README.md') return disabled()
    if (request.op === 'read') {
      const size = new TextEncoder().encode(demoText).length
      return {
        success: true,
        content: demoText,
        size,
        version: request.page ? null : String(revision),
        offset: 0,
        end: size,
        utf8: true
      }
    }
    if (request.op === 'save') {
      if (request.version !== String(revision)) return { success: false, message: '模拟文件已改变' }
      demoText = request.content
      return { success: true, version: String(++revision) }
    }
    return disabled()
  },
  uploadDirectory: disabled,
  uploadFiles: disabled,
  downloadFile: disabled,
  openFile: disabled,
  cancelFileTransfer: disabled,
  deleteFile: disabled,
  renameFile: disabled
}
export const rdp = {
  async connect() {
    return { success: true, message: '本地模拟桌面 · 未连接远程主机' }
  },
  async disconnect() {}
}
