import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blankContent, BUILTIN_TYPES, isDocument, now, promptOutput, savePrompt, saveType, syncUrl, variablesIn } from '../src/domain.mjs'
import { createWorkspace, makeBackup, mergeBackup, noteUse, parseBackup } from '../src/workspace.mjs'
import { getDocument, stageDocuments, allDocuments } from '../src/replica.mjs'
import { change } from '../src/actions.mjs'
import { openLocal } from '../desktop/storage.mjs'

const prompt = savePrompt(null, { ...blankContent('image'), title: '夜色', content: '在{{ 地点 }}拍摄{{地点}}', fields: { ratio: '{{比例}}' } })

test('image, chat and video fields render without recursive replacement or replacement-string escapes', () => {
  assert.deepEqual(variablesIn(prompt), ['地点', '比例'])
  const values = { 地点: '$&{{比例}}', 比例: '3:2' }
  assert.equal(promptOutput(prompt, BUILTIN_TYPES[1], values, true), '在$&{{比例}}拍摄$&{{比例}}\n\n[画幅比例]\n3:2')
  const video = savePrompt(null, { ...blankContent('video'), title: '视频', format: 'chat',
    messages: [{ role: 'system', content: '导演' }, { role: 'user', content: '拍{{场景}}' }],
    fields: { shots: '推近', camera: '环绕', duration: '8 秒' } })
  assert.match(promptOutput(video, BUILTIN_TYPES[2], { 场景: '海边' }, true), /\[System\]\n导演\n\n\[User\]\n拍海边\n\n\[分镜与动作\]\n推近/)
  assert.equal(isDocument(video), true)
})

test('SQLite restart retains pending edits, previous versions, soft deletes and local usage without reseeding', t => {
  const root = mkdtempSync(join(tmpdir(), 'promptnest-sqlite-'))
  const file = join(root, 'test.sqlite')
  let db = openLocal(file, { examples: false })
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  assert.deepEqual(allDocuments(db.state.replica), [])
  const edited = savePrompt(prompt, { ...prompt, title: '日出' })
  const deleted = { ...edited, deletedAt: now() }
  for (const doc of [prompt, edited, deleted]) db.commit({ ...db.state, replica: stageDocuments(db.state.replica, [doc]) })
  db.commit(noteUse(db.state, prompt.id))
  db.close()
  db = openLocal(file)
  assert.deepEqual(allDocuments(db.state.replica), [deleted])
  assert.equal(db.state.usage[prompt.id].count, 1)
  assert.equal(db.state.replica.pending[prompt.id].baseRev, 0)
  assert.equal(getDocument(db.state.replica, prompt.id).history[0].content.title, '夜色')
  const restored = savePrompt({ ...deleted, deletedAt: null }, deleted.history[0].content)
  assert.equal(restored.title, '夜色')
  assert.equal(restored.history[0].content.title, '日出')
  assert.equal(savePrompt(restored, restored), restored)
})

test('full backup, custom field identity, legacy arrays, failed imports and colliding edits', () => {
  const type = saveType(null, { name: '旅行', tone: 'green', fields: [{ id: 'trip', label: '行程', multiline: true }] })
  const doc = savePrompt(prompt, { ...prompt, typeId: type.id, fields: { trip: '两天' } })
  const empty = createWorkspace({ examples: false })
  const state = noteUse({ ...empty, replica: stageDocuments(empty.replica, [doc, type]) }, doc.id)
  const backup = parseBackup(JSON.stringify(makeBackup(state)))
  const merged = mergeBackup(empty, backup)
  assert.deepEqual(allDocuments(merged.state.replica), [doc, type])
  assert.deepEqual(merged.state.usage, state.usage)
  assert.equal(mergeBackup(merged.state, backup).imported, 0)
  const collision = mergeBackup(merged.state, { ...backup, documents: [doc, { ...type, name: '假期' }] })
  const items = allDocuments(collision.state.replica)
  assert.equal(items.length, 4)
  const repeated = mergeBackup(collision.state, { ...backup, documents: [doc, { ...type, name: '假期' }] })
  assert.equal(repeated.imported, 0)
  assert.equal(items.find(p => p.conflictOf === doc.id).typeId, items.find(t => t.name === '假期').id)
  assert.equal(parseBackup(JSON.stringify([{ id: 'legacy', type: 'text', content: '一\\n二', title: '旧版' }])).documents[0].content, '一\n二')
  assert.throws(() => parseBackup('[{}]'))
  assert.throws(() => parseBackup('{"version":1}'))
  const command = { action: 'put', previous: prompt, doc: { ...prompt, title: '另一端的编辑' } }
  assert.throws(() => change(state, command))
  const result = change(state, { ...command, allowCopy: true })
  assert.equal(allDocuments(result.state.replica).length, 3)
  assert.equal(getDocument(result.state.replica, result.id).conflictOf, prompt.id)
})

test('invalid server addresses, field definitions and oversized data are rejected', () => {
  for (const url of ['http://example.com', 'ftp://localhost', 'https://example.com/?a=b', 'no url']) assert.throws(() => syncUrl(url))
  assert.equal(syncUrl('http://127.0.0.1:39721/'), 'http://127.0.0.1:39721')
  assert.equal(syncUrl('https://example.com/my-service/'), 'https://example.com/my-service')
  const bad = { id: 'x', label: 'a', multiline: false }
  assert.throws(() => saveType(null, { name: '重复', tone: 'green', fields: [bad, bad] }))
  assert.equal(isDocument({ ...prompt, content: 'a'.repeat(30001) }), false)
  assert.equal(isDocument({ ...prompt, id: '__proto__' }), false)
})
