import { readFileSync, readdirSync } from 'node:fs'
import { tableReference } from '../src/shared/engine-capabilities.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseScript } from '../src/shared/query-script.js'
import { buildChanges, exportCursor } from '../src/components/query/utils/result-data.js'

test('单表编辑使用对应方言、模式和原始值', () => {
  for (const [dialect, engine, target, equality] of [
    ['mysql', 'MySQL', '\x60order\x60', '<=>'],
    ['postgres', 'PostgreSQL', '"sales"."order"', 'IS NOT DISTINCT FROM'],
    ['sqlite', 'SQLite', '"order"', 'IS']
  ]) {
    const editable = {table: 'order', fields: [{primary:true}, {}], dialect, schema: dialect==='postgres' ? 'sales' : undefined}
    const item = {editable, columns:['id','name'], rows:[[42,null]]}
    const { text, params } = buildChanges(item, new Map([[0,{row:[42,'新名称']}]]))
    assert.ok(text.startsWith('UPDATE '+target+' SET '))
    assert.ok(text.includes(' '+equality+' '))
    const [part] = parseScript(text, engine)
    assert.equal(part.kind,'UPDATE')
    assert.deepEqual(part.parameters.map(k => params[k]),['新名称',42,null])
  }
})

test('MongoDB 和 Redis 命令中的标点不会被当成 SQL 参数或分隔符', () => {
  for (const [engine, sql] of [['MongoDB','{"find":"users","filter":{"enabled":true}}'],['Redis','["GET","a;b:c"]']]) {
    const parts = parseScript(sql,engine)
    assert.equal(parts.length,1)
    assert.equal(parts[0].write,false)
    assert.deepEqual(parts[0].parameters,[])
  }
  assert.equal(parseScript('FLUSHDB','Redis')[0].write,true)
  assert.equal(parseScript('{"drop":"books"}','MongoDB')[0].write,true)
})

test('分批导出合并已加载和后续记录，读取失败只中止不提交', async () => {
  let data = '', commits = 0, aborts = 0
  const open = async () => ({
    write: async chunk => { data += chunk },
    close: async () => { commits++ },
    abort: async () => { aborts++ }
  })
  const req = {columns:['id'],rows:[[1]],stream:async consume => {await consume([[2],[3]])}}
  const run = () => exportCursor(req,'json','rows.json','rows',()=>{},new AbortController().signal,open)
  assert.equal(await run(),3)
  assert.deepEqual(JSON.parse(data), [{id:1},{id:2},{id:3}])
  req.stream = async () => { throw Error('读取失败') }
  await assert.rejects(run,/读取失败/)
  assert.equal(commits,1)
  assert.equal(aborts,1)
})

test('桌面服务的命令名称与 Tauri 注册表双向一致', () => {
  const api = new URL('../src/services/api/', import.meta.url)
  const files = readdirSync(api).filter(name => name.endsWith('.js')).concat('../workspace.js', '../../components/doc/document-storage.js')
  const calls = new Set()
  for (const file of files) {
    const source = readFileSync(new URL(file, api), 'utf8')
    const names = source.matchAll(/(?:\b(?:request|action|change|invoke)|\?\s*action\s*:\s*change\))\s*\(\s*['"]([a-z_]+)['"]/g)
    for (const [, name] of names) calls.add(name)
  }
  const rust = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const registration = rust.match(/register!\(([\s\S]*?)\);/)
  assert.ok(registration, '未找到 Rust 命令注册表')
  const registered = new Set(registration[1].split(/[,;\s]+/).filter(Boolean))
  const handlers = rust.match(/generate_handler!\[([^\]]+)\]/)
  assert.ok(handlers, '未找到 Tauri 独立注册的命令')
  for (const [, name] of handlers[1].matchAll(/::([a-z_]+)\s*(?=,|$)/g)) registered.add(name)
  assert.deepEqual([...calls].sort(), [...registered].sort())
})

test('生成查询时保留选中的模式和特殊标识符', () => {
  assert.equal(tableReference('DuckDB', 'sales', 'order'), '"sales"."order"')
  assert.equal(tableReference('达梦', '业务', '订单', undefined, 'SYSDBA'), '"业务"."订单"')
  assert.equal(tableReference('SQL Server', 'db', 'a]b', 'sales'), '[sales].[a]]b]')
})
