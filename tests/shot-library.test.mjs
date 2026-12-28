import assert from 'node:assert/strict'
import test from 'node:test'
import { BUILTIN_TYPES, isDocument, promptContent, promptOutput, savePrompt, variablesIn } from '../src/domain.mjs'
import { EXAMPLES } from '../src/examples.mjs'
import { makeShot, nextShot, compose, fromLibrary, toLibrary, canRefine, matchingDraft, archiveChanged } from '../src/shot.mjs'
import { shotSnapshot } from '../src/shot-schema.mjs'
import { createWorkspace, makeBackup, parseBackup, mergeBackup } from '../src/workspace.mjs'
import { allDocuments, stageDocuments, startExchange, exchangeRequest, finishExchange } from '../src/replica.mjs'
import { openService } from '../server/service.mjs'

const build = (stage = 2) => ({
  ...makeShot('landscape'), stage, number: 6, title: '岸边的松树',
  camera: 'custom', duration: '7.5', customCamera: '贴近地面向左移动半米',
  incoming: '沿用前一段尾帧的移动速度', imageModel: '静帧模型', videoModel: '动态模型',
  negative: '截断树冠', videoNegative: '突然摇镜', notes: '第一次试拍\n检查松针',
  first: { hash: 'local-only-1', name: 'local-only.png', width: 1920, height: 1080 },
  last: { hash: 'local-only-2', name: 'local-only.mp4', width: 1920, height: 1080 },
  plannedFirst: 'local-only-3', archived: { 2: { id: 'local-only-link' } },
  firstPrice: '440012', clipPrice: '440013', images: '4234', clips: '4235', cap: '440014',
  nextAction: 'local-only-next', nextEnd: 'local-only-end', futurePrivateField: 'local-only-extra',
})

test('all three stages reopen with exactly the saved creative fields, clean device state and an update link', () => {
  for (const stage of [0, 1, 2]) {
    const shot = build(stage)
    const doc = toLibrary(shot)
    const raw = JSON.stringify(doc)
    assert.doesNotMatch(raw, /local-only|44001[234]|"423[45]"|plannedFirst|firstPrice|clipPrice|archived/)
    assert.ok(!raw.includes(shot.id) && !raw.includes(shot.series))
    if (!stage) assert.doesNotMatch(raw, /突然摇镜|动态模型|贴近地面/)
    if (stage !== 2) assert.ok(!raw.includes(shot.incoming))
    assert.ok(canRefine(doc))
    const restored = fromLibrary(JSON.parse(raw))
    assert.deepEqual(shotSnapshot(restored), shotSnapshot(shot))
    assert.equal(restored.notes, shot.notes)
    assert.equal(restored.imageModel, shot.imageModel)
    assert.equal(compose(restored).positive, doc.content)
    if (stage) {
      assert.equal(restored.videoModel, shot.videoModel)
      assert.equal(compose(restored).target, compose(shot).target)
    }
    assert.equal(restored.archived[stage].id, doc.id)
    assert.equal(restored.first, null)
    assert.equal(restored.last, null)
    assert.equal(restored.cap, '')
    assert.notEqual(restored.id, shot.id)
    assert.notEqual(restored.series, shot.series)
    assert.equal(toLibrary(restored, doc), doc)
    assert.equal(nextShot(restored, 7).number, 7)
  }
  const fixed = toLibrary({ ...build(1), camera: 'fixed', customCamera: 'local-only-unused' })
  assert.ok(!JSON.stringify(fixed).includes('local-only'))
  assert.equal(fromLibrary(fixed).camera, 'fixed')
})

test('video settings not present in final output survive history, backup, restore, and metadata edits', () => {
  const original = toLibrary(build())
  const renamed = savePrompt(original, { ...original, title: '新版片名', folder: '电影', tags: ['晨景'], model: '模型二', description: '备注二' })
  const restored = fromLibrary(renamed)
  assert.equal(restored.notes, '备注二')
  assert.equal(restored.videoModel, '模型二')
  const edited = toLibrary({ ...restored, light: '新光线，仅用于目标图' }, { ...renamed, favorite: true })
  assert.equal(edited.id, original.id)
  assert.equal(edited.title, '新版片名')
  assert.deepEqual(edited.tags, ['晨景'])
  assert.equal(edited.folder, '电影')
  assert.equal(edited.favorite, true)
  assert.equal(edited.content, original.content)
  assert.equal(edited.history.length, 2)
  const workspace = createWorkspace({ examples: false })
  const text = JSON.stringify(makeBackup({ ...workspace, replica: stageDocuments(workspace.replica, [edited]) }))
  assert.doesNotMatch(text, /local-only/)
  const imported = mergeBackup(workspace, parseBackup(text))
  const [record] = allDocuments(imported.state.replica)
  assert.equal(fromLibrary(record).light, '新光线，仅用于目标图')
  assert.ok(!promptOutput(record, BUILTIN_TYPES[2], {}, true).includes('新光线'))
  const reverted = savePrompt(record, record.history[0].content)
  assert.equal(fromLibrary(reverted).light, restored.light)
  assert.equal(reverted.history[0].content.studio.light, '新光线，仅用于目标图')
  assert.deepEqual(promptContent(reverted).studio, original.studio)
  assert.equal(mergeBackup(imported.state, parseBackup(text)).imported, 0)
})

test('old templates, plain archives and direct edits never resurrect stale shot text', () => {
  const example = fromLibrary(EXAMPLES[0])
  assert.match(example.subject, /穿深色风衣的行人/)
  assert.equal(example.ratio, '16:9')
  const plain = toLibrary(build(), null, false)
  assert.ok(!Object.hasOwn(plain, 'studio'))
  assert.ok(!canRefine(plain))
  assert.equal(fromLibrary(plain).action, plain.content)
  assert.equal(fromLibrary(plain).duration, '7.5')
  assert.deepEqual(fromLibrary(plain).archived, {})
  const doc = toLibrary(build())
  for (const manual of [{ ...doc, content: '用当前正文' }, { ...doc, fields: { ...doc.fields, negative: '新负面词' } }]) {
    assert.equal(canRefine(manual), false)
    assert.equal(fromLibrary(manual).action, manual.content)
    assert.equal(fromLibrary(manual).videoNegative, manual.fields.negative)
  }
  const flattened = toLibrary(build(), doc, false)
  assert.ok(!canRefine(flattened))
  assert.ok(canRefine(flattened.history[0].content))
})

test('filling a template substitutes each field once and never overwrites the editable template', () => {
  const shot = { ...build(), subject: '一株{{植物}}', action: '向{{方向}}移动', negative: '避免{{特征}}' }
  const doc = toLibrary(shot)
  assert.deepEqual(variablesIn(doc, false), ['方向'])
  assert.deepEqual(variablesIn(doc).sort(), ['方向', '特征', '植物'].sort())
  const filled = fromLibrary(doc, { 植物: '松树', 方向: '$&{{植物}}', 特征: '虚焦' })
  assert.equal(filled.subject, '一株松树')
  assert.equal(filled.action, '向$&{{植物}}移动')
  assert.equal(filled.negative, '避免虚焦')
  assert.deepEqual(filled.archived, {})
  assert.notEqual(toLibrary(filled).id, doc.id)
  assert.equal(fromLibrary(doc).action, shot.action)
})

test('invalid studio metadata and local-only fields are rejected in live and historical records', () => {
  const first = toLibrary(build())
  const doc = toLibrary({ ...build(), action: '转身' }, first)
  for (const invalid of [
    { first: { hash: 'x' } }, { cap: '1' }, { camera: '__proto__' }, { number: 0 }, { version: 2 }, { stage: 0 },
    { action: [] }, { subject: null }, { light: '字'.repeat(2501) }, { ratio: '0:0' }, { duration: 8 }, { duration: '8 秒' }, { incoming: undefined },
  ]) {
    const studio = { ...doc.studio, ...invalid }
    assert.equal(isDocument({ ...doc, studio }), false)
    const badHistory = structuredClone(doc)
    badHistory.history[0].content.studio = studio
    assert.equal(isDocument(badHistory), false)
    assert.throws(() => parseBackup(JSON.stringify({ format: 'promptnest-backup', version: 1, documents: [badHistory] })))
  }
  assert.throws(() => toLibrary({ ...build(), action: '字'.repeat(30000) }), /30000/)
})

test('reopening a local record preserves local assets only for an unchanged matching draft', () => {
  const shot = build()
  const doc = toLibrary(shot)
  const restored = fromLibrary(doc)
  const local = { ...shot, archived: restored.archived }
  assert.equal(matchingDraft([local], restored, doc), local)
  for (const update of [{ action: '尚未入库' }, { notes: '未提交' }, { stage: 1 }, { videoModel: '不同模型' }]) {
    assert.ok(!matchingDraft([{ ...local, ...update }], restored, doc))
  }
  const another = toLibrary({ ...shot, end: '停在岸边' }, doc)
  assert.ok(archiveChanged(restored.archived[2], { ...another, updatedAt: doc.updatedAt }))
  assert.ok(!matchingDraft([local], fromLibrary(another), another))
  assert.ok(!matchingDraft([local], fromLibrary({ ...doc, id: 'copy' }), { ...doc, id: 'copy' }))
})

test('a matching 0.2 draft can be upgraded locally, while opt-outs and changed drafts stay separate', () => {
  const shot = build()
  const plain = toLibrary({ ...shot, keepSettings: false })
  assert.equal(plain.studio, undefined)
  const restored = fromLibrary(plain)
  const ref = { id: plain.id, at: plain.updatedAt }
  const old = { ...shot, archived: { 2: ref } }
  assert.equal(matchingDraft([old], restored, plain), old)
  assert.ok(!matchingDraft([{ ...old, action: '尚未入库的动作' }], restored, plain))
  assert.ok(!matchingDraft([{ ...old, archived: { 2: { ...ref, head: null } } }], restored, plain))
})

test('service protocol handles competing edits of shot settings without losing either set of fields', t => {
  const service = openService(':memory:')
  t.after(service.close)
  function sync(replica, doc) {
    const flight = startExchange(doc ? stageDocuments(replica, [doc]) : replica)
    return finishExchange(flight, service.exchange(exchangeRequest(flight)))
  }
  const doc = toLibrary(build())
  const empty = createWorkspace({ examples: false }).replica
  const a = sync(empty, doc)
  const b = sync(empty)
  const a1 = sync(a, toLibrary({ ...fromLibrary(doc), scene: '左岸' }, doc))
  const b1 = sync(b, toLibrary({ ...fromLibrary(doc), scene: '右岸' }, doc))
  const a2 = sync(a1)
  for (const replica of [a2, b1]) {
    const docs = allDocuments(replica)
    assert.equal(docs.length, 2)
    assert.equal(docs.filter(item => item.conflictOf === doc.id).length, 1)
    assert.deepEqual(docs.map(item => fromLibrary(item).scene).sort(), ['左岸', '右岸'].sort())
    assert.ok(docs.every(item => canRefine(item.history[0].content)))
  }
})
