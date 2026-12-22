import { isMysqlFamily, quoteIdentifier } from './engine-capabilities.js'

export const maintenance = {
  check: {
    label: '检查表',
    purpose: '检查表和索引是否存在错误。适合排查读表异常，不会自动修复问题。',
    impact: '检查可能扫描大量数据并影响并发访问。大表建议在业务低峰期执行。',
    done: '本次检查未报告错误。'
  },
  optimize: {
    label: '优化表',
    purpose: '整理表和索引的存储空间。适合大量删除或更新数据后评估使用。',
    impact: '可能重建整张表、占用额外磁盘空间并短暂锁表。建议在业务低峰期执行。',
    done: '数据库已完成维护。实际释放空间和查询速度变化需要另行测量。'
  },
  analyze: {
    label: '分析表',
    purpose: '更新数据分布统计信息，帮助查询优化器选择索引和多表连接顺序。',
    impact: '适合批量导入或数据分布变化后执行。统计信息更新后，查询计划可能改变。',
    done: '统计分析命令已完成。可用 EXPLAIN 查看具体查询的执行计划。'
  },
  vacuum: {
    label: '清理表',
    purpose: '清理更新或删除后留下的旧行版本，让可用空间供表内复用。',
    impact: '清理会产生磁盘读写，通常不会直接缩小表文件。',
    done: '清理命令已完成。'
  },
  reindex: {
    label: '重建索引',
    purpose: '根据表中的数据重新构建索引，可用于处理索引膨胀等问题。',
    impact: '重建期间可能阻塞写入并占用额外磁盘空间，请安排维护窗口。',
    done: '索引重建命令已完成。'
  }
}

export function maintenanceSql(engine, schema, table, kind) {
  const mysql = isMysqlFamily(engine)
  const prefix = kind.toUpperCase() + (mysql || kind === 'reindex' ? ' TABLE' : '')
  const owner = engine.toLowerCase() === 'postgresql' ? quoteIdentifier(engine, schema ?? 'public') + '.' : ''
  return prefix + ' ' + owner + quoteIdentifier(engine, table)
}

export function maintenanceReport(kind, result, engine) {
  const rows = (result.rows || []).map(row => {
    const fields = Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]))
    return {
      table: fields.table, operation: fields.op,
      type: String(fields.msg_type || '').toLowerCase(),
      message: String(fields.msg_text ?? JSON.stringify(row))
    }
  })
  const report = (tone, title, summary) => ({ tone, title, summary, rows })
  if (result.simulated) return report('info', '模拟演示', '未连接真实数据库，没有执行维护命令。')
  if (!result.success) return report('error', '执行失败', result.message || '请检查数据库连接和操作权限。')
  if (rows.some(r => r.type === 'error' || /operation failed|corrupt|invalid|^failed$/i.test(r.message)))
    return report('error', '数据库报告错误', '请查看下方错误原文，确认原因后再处理。')
  if (result.truncated || rows.some(r => r.type === 'warning'))
    return report('warning', '需要关注', result.truncated ? '返回的结果过多，仅展示部分明细。' : '数据库返回了警告，请核对下方明细。')
  if (!rows.length && !isMysqlFamily(engine))
    return report('info', '命令已完成', '数据库未返回逐项结果。')
  const status = rows.filter(r => r.type === 'status')
  if (!status.length || status.some(r => !/^(OK|Table is already up to date)$/i.test(r.message.trim())))
    return report('warning', '结果待确认', rows.length ? '数据库未明确返回正常状态，请核对明细。' : '数据库未返回维护明细，无法确认结果。')
  if (status.every(r => /already up to date/i.test(r.message)))
    return report('info', '无需重复处理', '数据库报告该表已是最新状态。')
  if (kind === 'optimize' && rows.some(r => /recreate\s*\+\s*analyze/i.test(r.message)))
    return report('success', '优化已完成', '数据库改用重建表并更新统计信息的方式完成优化，最终状态为 OK。')
  return report('success', '执行完成', maintenance[kind].done)
}
