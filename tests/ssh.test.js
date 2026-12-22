import assert from 'node:assert/strict'
import test from 'node:test'
import {
  cleanPaste,
  commandText,
  shellQuote,
  metrics,
  elapsed,
  identity
} from '../src/components/ssh/model.js'
import { ssh } from '../src/services/mock/remote.js'

test('仅填入不会提交命令或传递控制字符', () => {
  assert.equal(commandText('pwd\r\n', false), 'pwd')
  assert.throws(() => commandText('pwd\nls', false))
  assert.equal(cleanPaste('a\u0003b\u001b\t'), 'a b  ')
  assert.equal(commandText('pwd\r\nls\n', true), 'pwd\rls\r')
})
test('文件名作为单个 shell 参数处理', () => {
  assert.equal(shellQuote("foo's $file"), "'foo'\\''s $file'")
})
test('速率从两个时点计算，缺失值和计数器复位不伪造为零', () => {
  const last = { time: 2, total: 200, idle: 30, tx: 45, rx: 200 }
  const now = { time: 5, total: 300, idle: 110, tx: 75, rx: 100 }
  assert.deepEqual(metrics(null, now), {})
  assert.deepEqual(metrics(now, now), {})
  const values = metrics(last, now)
  assert.equal(values.tx, 10)
  assert.equal(values.rx, null)
  assert.equal(Math.round(values.cpu), 20)
  assert.equal(values.read, null)
})
test('生产环境目标包含用户、主机和端口，跨天时长不回绕', () => {
  assert.equal(
    identity({ environment: 'production', name: 'API', username: 'ops', host: 'local', port: 2200 }),
    'PROD · API · ops@local:2200'
  )
  assert.equal(elapsed(90061), '25:01:01')
})
test('独立模拟会话不会串流，关闭一个不影响另一个', async () => {
  const records = { a: '', b: '' }
  const off = []
  for (const id of Object.keys(records)) {
    off.push(ssh.onOutput(id, (data) => (records[id] += data)))
    await ssh.connect({ sessionId: id })
  }
  await ssh.write('a', 'pwd\r')
  await ssh.write('a', 'exit\r')
  await ssh.write('b', 'ls\r')
  assert.match(records.a, /\/home\/demo/)
  assert.doesNotMatch(records.a, /README/)
  assert.match(records.b, /README/)
  assert.doesNotMatch(records.b, /\/home\/demo/)
  off.forEach((fn) => fn())
  await ssh.disconnect('b')
})
import { pendingAfter } from '../src/components/ssh/model.js'
test('仅填入或输入半行阻止后续同步执行，回车或中断后解除', () => {
  assert.equal(pendingAfter(false, 'df -h'), true)
  assert.equal(pendingAfter(true, '\x7f'), true)
  assert.equal(pendingAfter(true, '\x03'), false)
  assert.equal(pendingAfter(true, 'pwd\r'), false)
  assert.equal(pendingAfter(false, 'pwd\rfoo'), true)
})
test('模拟编辑器拒绝覆盖另一会话的新版本', async () => {
  const request = { path: '/home/demo/README.md', op: 'read' }
  await ssh.connect({ sessionId: 'editor' })
  const file = await ssh.fileAction('editor', request)
  const change = { ...request, op: 'save', version: file.version, content: 'updated' }
  assert.equal((await ssh.fileAction('editor', change)).success, true)
  assert.equal((await ssh.fileAction('editor', { ...change, content: 'stale' })).success, false)
  assert.equal((await ssh.fileAction('editor', request)).content, 'updated')
  await ssh.disconnect('editor')
})
