import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPairs, checkPairs, remainingTables, updateSelection } from '../src/components/advanced-tools/transfer-plan.js'

const tables = ['a', 'b', 'c'].map(name => ({ name }))
test('搜索后全选和反选不影响其他已选表', () => {
  const selected = new Set(['a', 'b'])
  const matches = tables.slice(1)
  assert.deepEqual([...updateSelection(selected, matches, 'all')], ['a', 'b', 'c'])
  assert.deepEqual([...updateSelection(selected, matches, 'invert')], ['a', 'c'])
  assert.deepEqual([...selected], ['a', 'b'])
})

test('单表映射不覆盖多表选择，拦截同表及消失的目标表', () => {
  const mapping = { source: 'a', target: 'b' }
  const one = new Set(['a'])
  assert.equal(buildPairs(tables, tables, one, mapping, true)[0].targetTable, 'b')
  assert.ok(buildPairs(tables, [], one, mapping, false)[0].error)
  assert.ok(buildPairs(tables, tables, one, null, true)[0].error)
  const pairs = buildPairs(tables, tables.slice(0, 1), new Set(['a','c']), mapping, false)
  assert.deepEqual(pairs.map(p => [p.targetTable, p.action]), [['a','transfer'],['c','create']])
})

test('检查可写字段并保留每张表的异常，续传排除已完成表', async () => {
  const pairs = buildPairs(tables, tables, new Set(['a','b','c']), null, false)
  const reports = []
  await checkPairs(pairs, async (side, name) => {
    if (name === 'c') throw Error('无权限')
    return { columns: [{ name: 'id', generated: side === 'target' && name === 'b' }] }
  }, n => reports.push(n))
  assert.deepEqual(reports, [1,2,3])
  assert.equal(pairs[0].error, '')
  assert.match(pairs[1].error, /id/)
  assert.equal(pairs[2].error, '无权限')
  assert.deepEqual([...remainingTables(pairs, {completedTables: 2, skipped:['b']})], ['b','c'])
})
