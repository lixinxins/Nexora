// “未分组”只用作折叠状态的键，保存时仍使用 null。
export const UNGROUPED = 'ungrouped'

export function groupConnections(groups, connections, category, filtering) {
  const buckets = new Map()
  for (const group of groups) {
    if (group.category === category) buckets.set(group.id, { group, members: [] })
  }
  const ungrouped = { group: null, members: [] }
  for (const connection of connections) {
    const bucket = buckets.get(connection.groupId) ?? ungrouped
    bucket.members.push(connection)
  }
  const result = [...buckets.values()].filter(({ members }) => !filtering || members.length)
  if (ungrouped.members.length) result.push(ungrouped)
  return result
}

export function remoteAddress(connection) {
  const { engine, host, port, username } = connection
  if (!host) return engine
  const server = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `${engine} · ${username ? username + '@' : ''}${server}:${port || (engine === 'RDP' ? 3389 : 22)}`
}

// 同一台服务器可以开多个标签，只要有一个已连接的会话就显示在线。
const priority = { offline: 0, external: 1, failed: 2, connecting: 3, online: 4 }
export function remoteConnectionStates(tabs) {
  const states = new Map()
  for (const { connection, sessionStatus } of tabs) {
    if (priority[sessionStatus] > priority[states.get(connection.id) ?? 'offline']) {
      states.set(connection.id, sessionStatus)
    }
  }
  return states
}
