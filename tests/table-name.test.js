import assert from 'node:assert/strict'
import test from 'node:test'
import initSqlJs from 'sql.js'
import { issues, newDesign, ddl } from '../src/shared/table-design.js'
import { tableNameError } from '../src/shared/table-name.js'
import { tableReference } from '../src/shared/engine-capabilities.js'
import { tableApi, describe } from '../src/services/mock/tables.js'

test('表设计和重命名接受中文、数字、特殊符号与关键字，按完整表名转义', () => {
  for (const engine of ['MySQL', 'PostgreSQL', 'SQLite']) {
    for (const tableName of ['2026', '_订单', 'user-info', '订单 (备份).#@$', 'select', 'a"b', "x'y", 'a\x60b']) {
      assert.equal(tableNameError(engine, tableName), '')
      const draft = { ...newDesign(engine), tableName }
      assert.equal(issues(draft, engine).length, 0)
      assert.ok(ddl(draft, engine, 'demo').create.includes(tableReference(engine, 'demo', tableName)))
    }
  }
  assert.equal(tableReference('SQL Server', 'db', 'a.b]c'), '[dbo].[a.b]]c]')
})

test('拒绝空名称并按数据库区分字符数、字节数和保留前缀', () => {
  for (const name of ['', '   ', 'a\0b', 'a ', 'x'.repeat(65), '🙂']) assert.ok(tableNameError('MySQL', name))
  assert.equal(tableNameError('MySQL', '中'.repeat(64)), '')
  assert.equal(tableNameError('PostgreSQL', '中'.repeat(21)), '')
  assert.ok(tableNameError('PostgreSQL', '中'.repeat(22)))
  assert.ok(tableNameError('SQLite', 'SQLITE_user'))
  assert.equal(tableNameError('SQLite', 'sqlite-user'), '')
  assert.ok(tableNameError('SQL Server', 'a'.repeat(129)))
})

test('SQLite 复制后保留带括号、引号和点号的表名与数据', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  try {
    const api = tableApi(() => db)
    const source = '2026 订单(原表)"#'
    const target = 'sqlite-备份.$'
    api.create({ tableName: source, columns: [{name:'id', type:'INTEGER'}] })
    db.run('INSERT INTO ' + tableReference('SQLite', '', source) + ' VALUES (42)')
    api.copy({ sourceTableName: source, targetTableName: target, includeData: true })
    assert.ok(describe(db, 'main').tables.some(t => t.name === target))
    api.rename({ currentTableName: target, newTableName: 'select' })
    assert.equal(db.exec('SELECT id FROM "select"')[0].values[0][0], 42)
  } finally {
    db.close()
  }
})
