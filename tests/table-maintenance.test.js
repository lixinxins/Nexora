import test from 'node:test'
import assert from 'node:assert/strict'
import { maintenance, maintenanceSql, maintenanceReport } from '../src/shared/table-maintenance.js'
import { engineCapabilities } from '../src/shared/engine-capabilities.js'

const row = (Msg_type, Msg_text) => ({ Table: 'demo.books', Op: 'optimize', Msg_type, Msg_text })
const report = (...rows) => maintenanceReport('optimize', { success: true, rows }, 'MySQL')

test('所有已启用的维护项目有说明，预览按方言转义表名', () => {
  for (const engine of Object.values(engineCapabilities))
    for (const kind of engine.maintenance) assert.ok(maintenance[kind]?.purpose)
  assert.equal(maintenanceSql('MySQL', null, 'a\x60b', 'check'), 'CHECK TABLE \x60a\x60\x60b\x60')
  assert.equal(maintenanceSql('PostgreSQL', 'log', '订单.表', 'reindex'), 'REINDEX TABLE "log"."订单.表"')
  assert.equal(maintenanceSql('PostgreSQL', null, 'books', 'analyze'), 'ANALYZE "public"."books"')
})

test('保留 InnoDB 的重建提示和最终状态，解释实际执行方式', () => {
  const note = 'Table does not support optimize, doing recreate + analyze instead'
  const result = report(row('note', note), row('status', 'OK'))
  assert.equal(result.tone, 'success')
  assert.match(result.summary, /重建表/)
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows[0].message, note)
})

test('SQL 成功响应中的错误或警告不能被 OK 覆盖，缺少明细不推断成功', () => {
  assert.equal(report(row('error', 'Table missing'), row('status', 'OK')).tone, 'error')
  assert.equal(report(row('status', 'Operation failed')).tone, 'error')
  assert.equal(report(row('warning', 'Skipped'), row('status', 'OK')).tone, 'warning')
  assert.equal(report(row('status', 'Table is already up to date')).title, '无需重复处理')
  assert.equal(report().tone, 'warning')
  assert.equal(maintenanceReport('analyze', { success: false, message: 'denied' }, 'MySQL').summary, 'denied')
  assert.equal(maintenanceReport('check', { simulated: true, success: true }, 'MySQL').title, '模拟演示')
  assert.equal(maintenanceReport('vacuum', { success: true, rows: [] }, 'PostgreSQL').tone, 'info')
})
