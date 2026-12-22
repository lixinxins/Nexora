export const databaseKey = (target) => `${target.connection.id}\u0000${target.database.name}`
export const tableKey = (target) => `${databaseKey(target)}\u0000${target.table.name}`
export const labelStatus = {
  same: '一致',
  added: '目标新增',
  removed: '目标缺少',
  changed: '已变更'
}
