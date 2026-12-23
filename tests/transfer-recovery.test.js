import test from 'node:test'
import assert from 'node:assert/strict'
import { recoveryBlocks, resumeConfig } from '../src/components/advanced-tools/transfer-recovery.js'

const config = {
  scope: 'all', content: 'both',
  source: { connectionId: 1, databaseName: 'from' },
  target: { connectionId: 2, databaseName: 'to' },
  renames: { a: 'A' }
}
const first = { mode: 'transfer', id: '1', config, started: 1, remaining: ['a', 'b'], skipped: ['empty'] }

test('older replacement is blocked only for intersecting target on same route', () => {
  const next = { ...first, id: '2', started: 2, committed: ['A'], remaining: ['b'] }
  assert.equal(recoveryBlocks([first, next]).has(first.id), true)
  assert.equal(recoveryBlocks([first, { ...next, committed: ['other'] }]).size, 0)
  assert.equal(recoveryBlocks([first, { ...next, config: { ...config, target: { connectionId: 3 } } }]).size, 0)
  assert.equal(recoveryBlocks([{ ...first, resumedBy: '2' }]).has('1'), true)
})

test('old empty targets are reconciled in backend and not silently lost', () => {
  const result = resumeConfig({ ...first, skipped: ['empty', 'A'], remaining: ['b'] })
  assert.deepEqual(result.selected, ['b', 'empty', 'a'])
  assert.deepEqual(result.recovery.missingOnly, ['empty', 'a'])
  assert.equal(result.recovery.resumeId, '1')
  assert.deepEqual(resumeConfig({ ...first, emptyStructureChecked: true }).selected, ['a', 'b'])
})

test('重建不要求新旧字段相同，遇到外键依赖保留原表', async () => {
  const { default: init } = await import('sql.js')
  const { tableApi } = await import('../src/services/mock/tables.js')
  const SQL = await init()
  const db = new SQL.Database()
  try {
    db.run("CREATE TABLE t(old TEXT); INSERT INTO t VALUES('legacy')")
    const api = tableApi(() => db)
    const input = { tableName: 't', rebuild: true, columns: [{name: 'id', type: 'INTEGER', primaryKey: true}] }
    api.create(input)
    assert.equal(db.exec('SELECT count(id) FROM t')[0].values[0][0], 0)
    db.run('INSERT INTO t VALUES(1); CREATE TABLE child(id INTEGER REFERENCES t(id))')
    assert.throws(() => api.create(input), /外键/)
    assert.equal(db.exec('SELECT id FROM t')[0].values[0][0], 1)
  } finally { db.close() }
})
