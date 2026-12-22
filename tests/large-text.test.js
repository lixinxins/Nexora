import test from 'node:test'
import assert from 'node:assert/strict'
import initSqlJs from 'sql.js'
import { tableBrowser } from '../src/services/mock/table-browser.js'
import { textSegments } from '../src/components/grid/text-segments.js'

test('分段不拆开换行或 Unicode 代理对，合并保留原文', () => {
  for (const boundary of ['🙂', '\r\n']) {
    const text = '中'.repeat(16383) + boundary + '正文'.repeat(50000)
    const parts = textSegments(text)
    assert.equal(parts.join(''), text)
    assert.ok(parts.every(s => s.length <= 16384 && s.isWellFormed() && !s.endsWith('\r')))
  }
})

test('长文本预览、全文搜索、分块读取和分段修改后保存', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  try {
    const original = '<h2>中文🙂</h2>\r\n'.repeat(18000) + 'EndOfBook'
    db.run('CREATE TABLE books (id INTEGER PRIMARY KEY, booktext TEXT)')
    db.run('INSERT INTO books VALUES (1, ?)', [original])
    const api = tableBrowser(() => db, () => ({}))
    const { token, rows } = api.browse({ tableName: 'books', limit: 20, offset: 0 })
    assert.equal(rows[0][1].deferred, 'text')
    assert.ok(!rows[0][1].preview.includes('EndOfBook'))
    assert.deepEqual(api.readCells(token, [], [], { findText: 'endofbook', cells: [[0, 1]] }).matches, [[0, 1]])
    let full = ''
    while (full.length < original.length) {
      const data = api.readCells(token, [0], [1], { textOffset: full.length })
      assert.ok(data.end > full.length)
      full += data.chunk
    }
    assert.equal(full, original)
    assert.equal(api.readCells(token, [0], [1]).rows[0][0], original)
    const parts = textSegments(full)
    parts[1] = '修改' + parts[1]
    const expected = original.slice(0, parts[0].length) + '修改' + original.slice(parts[0].length)
    api.changePage({ token, edits: [{ index: 0, changes: { 1: parts.join('') } }] })
    assert.equal(db.exec('SELECT booktext FROM books')[0].values[0][0], expected)
  } finally {
    db.close()
  }
})

import { saveChanges, reviewText } from '../src/components/grid/text-save.js'

test('长文本保存按顺序分块，原始草稿不变，仅提交一次', async () => {
  const text = '中'.repeat(65535) + '🙂' + '<p>正文</p>'.repeat(100000)
  const options = { token: 'page', edits: [{ index: 0, changes: { 1: text, 2: '短文本' } }] }
  let received = ''
  let commits = 0
  const progress = []
  const api = {
    async stageText({ offset, chunk }) {
      assert.equal(offset, received.length)
      assert.ok(chunk.isWellFormed() && chunk.length <= 65536)
      received += chunk
      return { success: true }
    },
    async changePage(input) {
      commits++
      assert.equal(received, text)
      assert.deepEqual(input.edits[0].changes[1], { stagedText: 0, length: text.length })
      assert.equal(input.edits[0].changes[2], '短文本')
      return { success: true }
    }
  }
  await saveChanges(api, options, p => progress.push(p))
  assert.equal(progress.at(-2).percent, 100)
  assert.equal(commits, 1)
  assert.equal(options.edits[0].changes[1], text)
  assert.ok(reviewText(text).length < 512)
})

test('传输中断会清理暂存内容，保留草稿且不提交', async () => {
  const text = '原文'.repeat(100000)
  const options = { token: 'page', edits: [{ index: 2, changes: { 3: text } }] }
  let discarded = false
  const api = {
    async stageText({ offset, discard }) {
      if (discard) discarded = true
      return { success: !offset, message: '中断' }
    },
    async changePage() { assert.fail('不应调用保存') }
  }
  await assert.rejects(saveChanges(api, options, () => {}), /中断/)
  assert.ok(discarded)
  assert.equal(options.edits[0].changes[3], text)
})
