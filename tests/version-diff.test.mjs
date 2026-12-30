import assert from 'node:assert/strict'
import test from 'node:test'
import { lineDiff, versionText } from '../src/version-diff.mjs'

test('line diff reports unchanged, added and removed lines', () => {
  const same = lineDiff('第一行\n第二行', '第一行\n第二行')
  assert.equal(same.changed, false)
  assert.equal(same.lines.length, 2)
  const changed = lineDiff('第一行\n旧的第二行\n第三行', '第一行\n新的第二行\n第三行')
  assert.equal(changed.changed, true)
  assert.ok(changed.lines.some(line => line.type === 'removed' && line.text === '旧的第二行'))
  assert.ok(changed.lines.some(line => line.type === 'added' && line.text === '新的第二行'))
  assert.equal(changed.added, 1)
  assert.equal(changed.removed, 1)
})

test('line diff handles empty input and pure additions', () => {
  assert.deepEqual(lineDiff('', ''), { lines: [], added: 0, removed: 0, changed: false })
  const added = lineDiff('', '新的一行')
  assert.equal(added.added, 1)
  assert.equal(added.removed, 0)
  const removed = lineDiff('要删除', '')
  assert.equal(removed.removed, 1)
})

test('chat versions compare with role labels, plain versions compare raw text', () => {
  const chat = { format: 'chat', messages: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '收到' }] }
  assert.equal(versionText(chat), '[user]\n你好\n\n[assistant]\n收到')
  assert.equal(versionText({ format: 'plain', content: '正文' }), '正文')
  const changed = lineDiff(versionText(chat), versionText({ ...chat, messages: [...chat.messages.slice(0, 1), { role: 'assistant', content: '好的' }] }))
  assert.ok(changed.changed)
})
