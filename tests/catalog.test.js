import test from 'node:test'
import assert from 'node:assert/strict'
import {catalogColumns,catalogRows,filterOptions,formatBytes,formatValue,searchRows,sortRows,sumKnown} from '../src/components/catalog/model.js'

const tables = [
  {name:'orders',comment:'订单',columns:[{name:'id',primary:true},{name:'tenant_id',comment:''}],indexes:['idx']},
  {name:'orders_2',comment:'',columns:[{name:'uid',primary:true},{name:'id',primary:true}],indexes:[]},
  {name:'log',comment:'日志',columns:[{name:'time'}],indexes:[]}
]
const stats = [{name:'orders',rows:'0',totalSize:'0'},{name:'orders_2',rows:'2000',totalSize:1048576}]
const relations = [{from:'orders',fromSchema:'app',to:'log',toSchema:'other'}]
const rows = catalogRows(tables,{stats,relations},new Map(),false,'app')
const keys = new Set(catalogColumns('PostgreSQL', false).map(c=>c.key))

test('按方言展示表统计列，非关系对象不展示关系字段',()=>{
  assert.ok(keys.has('vacuumed') && !keys.has('engine'))
  for(const engine of ['MySQL','MariaDB','TiDB']) assert.ok(catalogColumns(engine,false).some(c=>c.key==='charset'))
  for(const engine of ['DuckDB','SQL Server','ClickHouse','达梦']) assert.ok(catalogColumns(engine,true).some(c=>c.key==='rows'))
  for(const engine of ['MongoDB','Redis']) assert.ok(!catalogColumns(engine,true).some(c=>c.key==='primary'))
})
test('统计区分零值和缺失，未知行数不参与空表统计，排序始终置后',()=>{
  assert.equal(sumKnown(rows,'rows'),null)
  assert.equal(sumKnown(rows.slice(0,2),'rows'),2000)
  assert.equal(formatBytes(0),'0 B')
  assert.equal(formatBytes(null),'—')
  assert.equal(formatValue('rows',0),'≈ 0')
  assert.equal(formatValue('rows',0,true),'0')
  for(const order of [-1,1]) assert.equal(sortRows(rows,'rows',order).at(-1).name,'log')
  const counts=Object.fromEntries(filterOptions(rows,keys,1).map(f=>[f.id,f.count]))
  assert.deepEqual(counts,{all:3,data:1,empty:1,noPK:1,noIndex:2,noComment:1,noFieldComment:1,large:1})
})
test('支持字段、注释、前缀搜索和精确计数覆盖，跨模式同名表不混用',()=>{
  assert.equal(searchRows(rows,'TENANT','field')[0].name,'orders')
  assert.equal(searchRows(rows,'订单','all').length,1)
  assert.equal(searchRows(rows,'order','prefix').length,2)
  assert.equal(rows[1].primary,'uid, id')
  assert.equal(rows[0].foreignKeys,1)
  assert.equal(rows[2].incoming.length,0)
  const exact=catalogRows(tables,{stats},new Map([['orders',8]]),false,'app')
  assert.equal(exact[0].rows,8)
  assert.equal(exact[0].exact,true)
})
test('只读驱动未提供的字段和索引不计为零',()=>{
  const [unknown]=catalogRows([{name:'demo',columns:[],indexes:[]}],{},new Map(),true,'main')
  assert.equal(unknown.columns,null)
  assert.equal(unknown.indexes,null)
  assert.equal(unknown.primary,null)
  const [loaded]=catalogRows([{name:'demo'}],{columns:[{name:'id',table:'demo',primary:1}]},new Map(),true,'main')
  assert.equal(loaded.primary,'id')
})
