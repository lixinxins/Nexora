import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveToolDatabase } from '../src/components/advanced-tools/database-selection.js'
import { schemaRows } from '../src/components/advanced-tools/schema-compare.js'
import { parseScript } from '../src/shared/query-script.js'

function sample(prefix) {
  const columns = ['id', 'owner', 'title'].map((name, n) => ({
    _id: prefix + n,
    name,
    type: n === 2 ? 'TEXT' : 'INT'
  }))
  return {
    tables: [
      {
        tableName: 'items',
        columns,
        indexes: [
          {
            _id: prefix + 'ix',
            name: 'ix_owner',
            type: 'INDEX',
            columns: [prefix + 1, prefix + 2],
            desc: [prefix + 2]
          }
        ],
        foreignKeys: [
          {
            _id: prefix + 'fk',
            name: 'fk_owner',
            columns: [prefix + 1],
            referencedTable: 'owners',
            referencedColumns: ['id']
          }
        ]
      }
    ],
    objects: [{ kind: 'view', name: 'item_names', sql: 'SELECT title FROM items' }]
  }
}
test('结构对比不把不同数据库内部的字段编号当作变更', () => {
  assert.ok(schemaRows(sample('local'), sample('remote')).every((r) => r.status === 'same'))
})
test('识别同名索引顺序、外键目标和单边视图差异', () => {
  const target = sample('b')
  target.tables[0].indexes[0].columns.reverse()
  target.tables[0].foreignKeys[0].referencedColumns[0] = 'code'
  target.objects = []
  const rows = schemaRows(sample('a'), target)
  assert.deepEqual(
    rows.filter((r) => r.status !== 'same').map((r) => [r.kind, r.status]),
    [
      ['索引', 'changed'],
      ['外键', 'changed'],
      ['视图', 'source']
    ]
  )
})
test('定义不可读时报告待核对，不误判为相同', () => {
  const a = sample('a')
  a.objects[0].error = '无权限查看'
  assert.equal(schemaRows(a, sample('b')).find((r) => r.kind === '视图').status, 'unknown')
})
test('存储过程脚本识别输入参数和输出变量', () => {
  const statements = parseScript(
    'SET @nexora_out2 = :arg2; CALL `p`(:arg1, @nexora_out2); SELECT @nexora_out2;',
    'MySQL'
  )
  assert.deepEqual(
    statements.map((s) => s.parameters),
    [[':arg2'], [':arg1'], []]
  )
})

test('关系图打开表时保留所选数据库及模式，不混用同名表', () => {
  const sales = { name: 'sales', tables: [{ name: 'orders' }] }
  const database = { name: 'shop', schemas: [{ name: 'public', tables: [] }, sales] }
  const tools = { databasesByConnection: { 1: [{ name: 'other' }, database] }, tablesByDbKey: {} }
  const selection = { connectionId: '1', databaseName: 'shop', schemaName: 'sales' }
  const db = resolveToolDatabase(tools, selection)
  assert.equal(db.database, database)
  assert.equal(db.schemaName, 'sales')
  assert.equal(db.tables, sales.tables)
  const missing = resolveToolDatabase(tools, { ...selection, databaseName: 'missing' })
  assert.equal(missing.database, undefined)
  assert.deepEqual(missing.tables, [])
})

test('无模式数据库的关系图使用当前连接的数据库对象及表缓存', () => {
  const database = { name: 'shop' }
  const tables = [{ name: 'orders' }]
  const db = resolveToolDatabase(
    { databasesByConnection: { 2: [database] }, tablesByDbKey: { ['2\0shop']: tables } },
    { connectionId: '2', databaseName: 'shop' }
  )
  assert.equal(db.database.name, 'shop')
  assert.equal(db.schemaName, undefined)
  assert.equal(db.tables, tables)
})
