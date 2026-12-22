export function isRemote(connection) {
  return connection.engine === 'SSH' || connection.engine === 'RDP'
}

export function connectionSection(connection) {
  return isRemote(connection) ? 'ssh' : 'database'
}

export function sectionForKind(kind) {
  if (kind === 'terminal') return 'ssh'
  if (kind === 'doc') return 'doc'
  return 'database'
}

export function isStandalone(section) {
  return section === 'welcome' || section === 'toolbox' || section === 'settings'
}
