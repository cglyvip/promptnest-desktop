import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  assets, decodeAssetPack, encodeAssetPack, signatureDistance, similarAssets, sortAssets, validSignature,
} from '../desktop/assets.mjs'
import { averageHash, colorSignature, mergeSignatures } from '../src/asset-signature.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-assets-'))
  const file = join(root, 'assets.sqlite')
  let store = assets(file)
  const opened = new Set([store])
  const reopen = () => {
    const previous = store
    store = assets(file)
    opened.delete(previous)
    opened.add(store)
    try { previous.close() } catch {}
    return store
  }
  t.after(async () => {
    for (const item of opened) { try { item.close() } catch {} }
    opened.clear()
    await rm(root, { recursive: true, force: true })
  })
  const fresh = () => {
    const next = assets(join(root, 'fresh-' + Math.random().toString(36).slice(2) + '.sqlite'))
    opened.add(next)
    return next
  }
  return { file, reopen, fresh, get store() { return store } }
}

const png = await readFile(new URL('../src/mark.png', import.meta.url))
const signature = mergeSignatures(averageHash(Array.from({ length: 64 }, (_, i) => i % 7)),
  colorSignature(Array.from({ length: 64 }, (_, i) => 40 + i)))

test('asset signatures combine a 64-bit brightness shape with 64 color samples', () => {
  assert.equal(signature.length, 128)
  assert.ok(validSignature(signature))
  assert.equal(signatureDistance(signature, signature), 0)
  assert.ok(signatureDistance(signature, signature.map((value, index) => index < 64 ? 1 - value : Math.min(1, value + 0.25))) > 0)
  assert.equal(signatureDistance(signature, [1, 2]), null)
})

test('asset library stores original bytes, thumbnail, prompt version and survives restart', async t => {
  const { store, reopen, fresh } = await setup(t)
  const result = store.add({ name: '台灯参考.png', original: png, thumb: png, width: 256, height: 256,
    signature, origin: '素材库导入', source: { type: 'prompt', id: 'prompt-1', versionId: 'version-1' },
    prompt: { promptId: 'prompt-1', versionId: 'version-1', title: '台灯', model: 'vision-test', body: '暖色台灯' }, tags: ['台灯', '暖色'] })
  assert.equal(result.duplicate, false)
  const { id } = result.asset
  assert.equal(id, result.asset.sha256)
  assert.equal(result.asset.hasOriginal, true)
  assert.equal(result.asset.hasThumb, true)
  assert.equal(result.asset.prompt.title, '台灯')
  assert.equal(result.asset.source.versionId, 'version-1')
  assert.ok(Buffer.from(store.asset(id, 'original').bytes).equals(png))
  assert.ok(Buffer.from(store.asset(id, 'thumb').bytes).equals(png))
  const reopened = reopen()
  assert.deepEqual(reopened.detail(id), result.asset)
  assert.equal(reopened.list({ q: '暖色台灯' }).length, 1)
  assert.equal(reopened.list({ source: { type: 'prompt', id: 'prompt-1', versionId: 'version-1' } }).length, 1)
  assert.equal(reopened.list({ source: { type: 'prompt', id: 'prompt-1', versionId: 'other' } }).length, 0)
  assert.equal(reopened.add({ name: '重复.png', original: png, thumb: png, width: 256, height: 256, signature }).duplicate, true)
  assert.equal(reopened.list({}).length, 1)
})

test('asset library updates metadata without changing original identity and deletes it locally', async t => {
  const { store, reopen } = await setup(t)
  const { asset } = store.add({ name: '参考图.png', original: png, thumb: png, width: 256, height: 256, signature })
  const updated = store.update(asset.id, { source: { type: 'generation', id: 'job-1' },
    prompt: { promptId: 'job-1', versionId: 'current', title: '生成台灯', model: 'image-test', body: '暖光' }, tags: [' 新标签 ', '新标签'] })
  assert.equal(updated.sha256, asset.sha256)
  assert.deepEqual(updated.tags, ['新标签'])
  assert.equal(updated.source.type, 'generation')
  const reopened = reopen()
  assert.deepEqual(reopened.detail(asset.id), updated)
  assert.equal(reopened.remove(asset.id), true)
  assert.equal(reopened.list({}).length, 0)
  assert.throws(() => reopened.detail(asset.id), /找不到/)
})

test('similar asset search ranks the closest local visual signature without a network request', async t => {
  const { store } = await setup(t)
  const other = signature.map((value, index) => index < 64 ? 1 - value : 1 - value)
  const first = store.add({ name: '暖色台灯.png', original: png, thumb: png, width: 256, height: 256, signature })
  store.add({ name: '冷色风景.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png, width: 256, height: 256, signature: other })
  const result = store.list({ signature })
  assert.equal(result[0].id, first.asset.id)
  assert.equal(result[0].similarity, 100)
  assert.ok(result[0].similarity > result[1].similarity)
  assert.equal(similarAssets([{ id: 'x', signature }], [1, 2])[0], undefined)
})

test('asset list filters by exact tag and tag counts reflect the local library', async t => {
  const { store, reopen } = await setup(t)
  const first = store.add({ name: '暖色台灯.png', original: png, thumb: png, width: 256, height: 256, signature, tags: ['暖色', '台灯'] })
  store.add({ name: '冷色风景.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png, width: 256, height: 256,
    signature, tags: ['冷色'] })
  assert.equal(store.list({ tag: '暖色' }).length, 1)
  assert.equal(store.list({ tag: '暖' }).length, 0, 'tag filter is an exact label, not a substring')
  assert.equal(store.list({ tag: '暖色', q: '不存在' }).length, 0)
  assert.deepEqual(Object.fromEntries(store.tagCounts().map(item => [item.name, item.count])), { 暖色: 1, 台灯: 1, 冷色: 1 })
  const reopened = reopen()
  assert.equal(reopened.list({ tag: '台灯' })[0].id, first.asset.id)
})

test('asset tags can be applied in bulk without touching names, bytes or other tags', async t => {
  const { store, reopen } = await setup(t)
  const first = store.add({ name: 'a.png', original: png, thumb: png, width: 256, height: 256, signature, tags: ['原标签'] }).asset
  const second = store.add({ name: 'b.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png, width: 256, height: 256,
    signature: signature.map(value => 1 - value), tags: ['原标签', '保留'] }).asset
  const untouched = store.add({ name: 'c.png', original: Buffer.concat([png, Buffer.from([2])]), thumb: png, width: 256, height: 256,
    signature, tags: ['别人'] }).asset
  assert.deepEqual(store.applyTags([first.id, second.id], { add: ['新品', '新品'] }), { updated: 2 })
  assert.deepEqual(store.detail(first.id).tags, ['原标签', '新品'])
  assert.deepEqual(store.detail(second.id).tags, ['原标签', '保留', '新品'])
  assert.deepEqual(store.detail(untouched.id).tags, ['别人'])
  assert.deepEqual(store.applyTags([first.id, second.id], { remove: ['原标签'] }), { updated: 2 })
  assert.deepEqual(store.detail(first.id).tags, ['新品'])
  assert.deepEqual(store.detail(second.id).tags, ['保留', '新品'])
  assert.deepEqual(store.applyTags([first.id], { add: ['新品'] }), { updated: 0 })
  assert.equal(store.detail(first.id).name, first.name)
  assert.ok(Buffer.from(store.asset(first.id, 'original').bytes).equals(png))
  assert.deepEqual(reopen().detail(second.id).tags, ['保留', '新品'])
})

test('bulk asset tag changes validate every id before writing and roll back as a unit', async t => {
  const { store } = await setup(t)
  const first = store.add({ name: 'a.png', original: png, thumb: png, width: 256, height: 256, signature, tags: ['旧'] }).asset
  const second = store.add({ name: 'b.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png, width: 256, height: 256,
    signature, tags: ['旧'] }).asset
  assert.throws(() => store.applyTags([first.id, 'f'.repeat(64)], { add: ['新'] }), /找不到/)
  assert.deepEqual(store.detail(first.id).tags, ['旧'])
  assert.throws(() => store.applyTags([first.id], { add: [] }), /至少/)
  assert.throws(() => store.applyTags([first.id], { add: ['a\nb'] }), /单行/)
  assert.throws(() => store.applyTags([], { add: ['新'] }), /选择/)
  assert.throws(() => store.applyTags([first.id], { add: Array.from({ length: 25 }, (_, i) => 't' + i) }), /24/)
  assert.deepEqual(store.applyTags([first.id], { remove: ['旧'], add: ['新'] }), { updated: 1 })
  assert.deepEqual(store.detail(first.id).tags, ['新'], 'add and remove in one atomic change are applied together')
  assert.throws(() => store.applyTags([first.id], { add: undefined }), /至少/)
})

function taggedAsset(store, name, tags) {
  return store.add({ name, tags, width: 256, height: 256, signature, thumb: png,
    original: Buffer.concat([png, Buffer.from(name)]), source: { type: 'generation', id: 'local' },
    prompt: { promptId: 'local', title: '暖色', body: '暖色背景' } }).asset
}

test('library rename previews without writing and preserves positions, media and migrated metadata', async t => {
  const { store, reopen, fresh } = await setup(t)
  const names = Array.from({ length: 23 }, (_, i) => '标签' + i)
  const first = taggedAsset(store, 'a.png', ['暖色', ...names])
  const second = taggedAsset(store, 'b.png', ['a', '暖色', 'b'])
  const untouched = taggedAsset(store, 'c.png', ['暖色调'])
  const change = { action: 'rename', from: '暖色', to: '  温暖  ' }
  const before = store.list()
  const plan = store.previewTagChange(change)
  assert.equal(plan.to, '温暖')
  assert.equal(plan.affected, 2)
  assert.equal(plan.finalCount, 2)
  assert.deepEqual(plan.examples.sort(), ['a.png', 'b.png'])
  assert.deepEqual(store.list(), before)
  assert.deepEqual(store.applyTagChange(change, plan.revision), { updated: 2 })
  const db = reopen()
  const after = db.detail(first.id)
  assert.deepEqual(after, { ...first, updatedAt: after.updatedAt, tags: ['温暖', ...names] })
  assert.deepEqual(db.detail(second.id).tags, ['a', '温暖', 'b'])
  assert.equal(after.updatedAt, db.detail(second.id).updatedAt)
  assert.deepEqual(db.detail(untouched.id), untouched)
  assert.deepEqual(db.list({ tag: '暖色' }), [])
  assert.equal(db.list({ similarTo: first.id, tag: '温暖' })[0].similarity, 100)
  const target = fresh()
  assert.equal(target.importPack(db.exportPack()).assets, 3)
  assert.deepEqual(target.detail(first.id), after)
  assert.ok(Buffer.from(target.asset(first.id, 'original').bytes).equals(Buffer.concat([png, Buffer.from('a.png')])))
  assert.ok(Buffer.from(target.asset(first.id, 'thumb').bytes).equals(png))
})

test('library merge counts distinct assets and removal only deletes the exact tag', async t => {
  const { store } = await setup(t)
  const overlap = taggedAsset(store, 'both', ['旧', '保留', '新'])
  const source = taggedAsset(store, 'source', ['旧'])
  const target = taggedAsset(store, 'target', ['新'])
  const merge = { action: 'merge', from: '旧', to: '新' }
  const plan = store.previewTagChange(merge)
  assert.deepEqual([plan.affected, plan.overlap, plan.finalCount], [2, 1, 3])
  assert.deepEqual(store.applyTagChange(merge, plan.revision), { updated: 2 })
  assert.deepEqual(store.detail(overlap.id).tags, ['保留', '新'])
  assert.deepEqual(store.detail(source.id).tags, ['新'])
  assert.deepEqual(store.detail(target.id), target)
  assert.deepEqual(store.tagCounts(), [{ name: '新', count: 3 }, { name: '保留', count: 1 }])
  const remove = { action: 'remove', from: '新' }
  const preview = store.previewTagChange(remove)
  assert.equal(preview.finalCount, 0)
  assert.deepEqual(store.applyTagChange(remove, preview.revision), { updated: 3 })
  assert.equal(store.list().length, 3)
  assert.deepEqual(store.detail(overlap.id).tags, ['保留'])
  assert.deepEqual(store.detail(source.id).tags, [])
  assert.deepEqual(store.tagCounts(), [{ name: '保留', count: 1 }])
})

test('tag management requires a single valid name and explicit merge or removal', async t => {
  const { store } = await setup(t)
  const row = taggedAsset(store, 'source', ['旧', '新'])
  const rename = { action: 'rename', from: '旧', to: '重命名' }
  for (const to of [null, 42, ' ', '新', ' 旧 ', 'ab\ncd', 'a'.repeat(49), 'a、b', 'a，', 'a;b', ',a', 'a；b']) {
    assert.throws(() => store.previewTagChange({ ...rename, to }), /标签|分隔符/)
  }
  for (const bad of [null, {}, { action: 'remove' }, { action: 'remove', from: '不存在' },
    { action: 'merge', from: '旧', to: '不存在' }, { ...rename, action: 'other' }]) {
    assert.throws(() => store.previewTagChange(bad), /标签/)
  }
  assert.throws(() => store.applyTagChange(rename), /重新核对/)
  assert.throws(() => store.applyTagChange({ action: 'remove', from: '旧' }, store.previewTagChange(rename).revision), /重新核对/)
  assert.deepEqual(store.detail(row.id), row)
})

test('changed tag memberships invalidate confirmation even at identical counts', async t => {
  const { store } = await setup(t)
  const a = taggedAsset(store, 'a', ['旧'])
  const b = taggedAsset(store, 'b', ['新'])
  const change = { action: 'merge', from: '旧', to: '新' }
  const { revision } = store.previewTagChange(change)
  store.update(a.id, { tags: ['新'] })
  store.update(b.id, { tags: ['旧'] })
  assert.throws(() => store.applyTagChange(change, revision), /重新核对/)
  assert.deepEqual(store.detail(b.id).tags, ['旧'])
  const current = store.previewTagChange(change)
  store.applyTags([b.id], { add: ['其他'] })
  assert.equal(store.applyTagChange(change, current.revision).updated, 1)
  assert.deepEqual(store.detail(b.id).tags, ['新', '其他'])
})

test('a mid-write error rolls back all tag updates and releases the transaction', async t => {
  const { store, file } = await setup(t)
  for (let i = 0; i < 5; i++) taggedAsset(store, String(i), ['旧'])
  const change = { action: 'rename', from: '旧', to: '新' }
  const plan = store.previewTagChange(change)
  assert.equal(plan.examples.length, 3)
  const before = store.list()
  const direct = new DatabaseSync(file)
  try {
    direct.exec(`CREATE TRIGGER stop_second BEFORE UPDATE OF tags ON assets
      WHEN EXISTS (SELECT 1 FROM assets WHERE tags = '["新"]')
      BEGIN SELECT RAISE(ABORT, 'stop second update'); END`)
    assert.throws(() => store.applyTagChange(change, plan.revision), /stop second update/)
    assert.deepEqual(store.list(), before)
    direct.exec('DROP TRIGGER stop_second')
  } finally { direct.close() }
  assert.equal(store.applyTagChange(change, plan.revision).updated, 5)
})

test('local similar search excludes the selected asset, honours limits and combines other filters', async t => {
  const { store } = await setup(t)
  const close = signature.map((value, index) => index < 64 ? value : 1 - value)
  const far = signature.map(value => 1 - value)
  const first = store.add({ name: 'query.png', original: png, thumb: png, width: 256, height: 256, signature }).asset
  const near = store.add({ name: 'near.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png, width: 256, height: 256,
    signature: close }).asset
  store.add({ name: 'far.png', original: Buffer.concat([png, Buffer.from([2])]), thumb: png, width: 256, height: 256, signature: far })
  const results = store.list({ similarTo: first.id })
  assert.equal(results.length, 2)
  assert.equal(results[0].id, near.id)
  assert.ok(results[0].similarity > results[1].similarity)
  assert.equal(results.some(row => row.id === first.id), false, 'the source asset is not its own similar result')
  assert.equal(store.list({ similarTo: first.id, limit: 1 })[0].id, near.id)
  assert.equal(store.list({ similarTo: first.id, limit: 1 }).length, 1)
  assert.equal(store.list({ similarTo: first.id, kind: 'video' }).length, 0)
  assert.equal(store.list({ similarTo: first.id, tag: '无' }).length, 0)
  assert.throws(() => store.list({ similarTo: 'f'.repeat(64) }), /找不到/)
  assert.throws(() => store.list({ similarTo: 'bad' }), /编号/)
})

test('asset migration pack round-trips files, metadata and public presets without credentials', async t => {
  const { store, reopen, fresh } = await setup(t)
  const { asset } = store.add({ name: '带来源.png', original: png, thumb: png, width: 256, height: 256, signature,
    source: { type: 'prompt', id: 'p1', versionId: 'v1' },
    prompt: { promptId: 'p1', versionId: 'v1', title: '标题', model: 'model', body: '正文' }, tags: ['标签'] })
  const pack = encodeAssetPack({ assets: [{ ...asset, originalBytes: png, thumbBytes: png }],
    presets: [{ kind: 'text', name: '导入预设', protocol: 'chat', base: 'https://example.test/v1', model: 'text-model' }] })
  const text = pack.toString('latin1')
  assert.ok(!text.includes('encrypted') && !text.includes('credentialId') && !text.includes('apiKey'))
  const headLength = pack.readUInt32LE(8)
  const manifest = JSON.parse(pack.subarray(12, 12 + headLength).toString('utf8'))
  assert.equal(Object.hasOwn(manifest.assets[0], 'originalBytes'), false)
  assert.equal(Object.hasOwn(manifest.assets[0], 'thumbBytes'), false)
  assert.ok(headLength < 4096, 'binary media must not be serialized into the JSON manifest')
  assert.equal(pack.length, 12 + headLength + png.length * 2)
  const decoded = decodeAssetPack(pack)
  assert.equal(decoded.assets[0].name, '带来源.png')
  assert.ok(decoded.assets[0].originalBytes.equals(png))
  const target = fresh()
  const result = target.importPack(pack)
  assert.equal(result.assets, 1)
  assert.equal(result.presets, 1)
  assert.equal(target.detail(asset.id).prompt.title, '标题')
  assert.equal(target.presetList()[0].name, '导入预设')
  assert.equal(target.importPack(pack).assets, 0)
  const imported = reopen()
  assert.equal(imported.list({}).length, 1)
  assert.equal(imported.detail(asset.id).prompt.title, '标题')
  assert.equal(imported.importPack(pack).assets, 0)
})

test('asset migration rejects corrupt headers, mismatched digests, invalid metadata and trailing bytes', async () => {
  const header = Buffer.from('PNAS')
  assert.throws(() => decodeAssetPack(header), /不是有效/)
  const good = encodeAssetPack({ assets: [], presets: [] })
  assert.equal(decodeAssetPack(good).assets.length, 0)
  assert.throws(() => decodeAssetPack(Buffer.concat([good, Buffer.from('x')])), /尾部/)
  const broken = Buffer.from(good)
  broken.writeUInt32LE(999999, 8)
  assert.throws(() => decodeAssetPack(broken), /包头/)
  const bad = encodeAssetPack({ assets: [{ id: 'a'.repeat(64), sha256: 'a'.repeat(64), name: 'bad', kind: 'image',
    mime: 'image/png', ext: 'png', size: png.length, width: 10, height: 10, createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z', origin: '', tags: [], source: null, prompt: null, signature: null,
    hasOriginal: true, hasThumb: false, originalBytes: png }], presets: [] })
  assert.throws(() => decodeAssetPack(bad), /校验失败/)
})

test('asset migration rejects corrupt thumbnails and rolls back both stores when a preset cannot be saved', async t => {
  const { file } = await setup(t)
  const rollbackFile = join(dirname(file), 'rollback-source.sqlite')
  const source = assets(rollbackFile)
  const { asset } = source.add({ name: '缩略图.png', original: png, thumb: png, width: 256, height: 256, signature })
  const good = encodeAssetPack({ assets: [{ ...asset, originalBytes: png, thumbBytes: png }], presets: [] })
  const corrupt = Buffer.from(good)
  corrupt[corrupt.length - 10] ^= 0xff
  assert.throws(() => decodeAssetPack(corrupt), /缩略图数据损坏/)

  const pack = encodeAssetPack({ assets: [{ ...asset, originalBytes: png, thumbBytes: png }], presets: [
    { kind: 'text', name: '回滚预设', protocol: 'chat', base: 'https://example.test/v1', model: 'text-model' },
  ] })
  let modelWrites = 0
  const failing = {
    importPreset() { modelWrites++; throw new Error('synthetic model store failure') },
    removePreset() { throw new Error('remove must not be called before a write') },
  }
  assert.throws(() => source.importPack(pack, failing), /模型预设无法导入/)
  assert.equal(modelWrites, 1)
  assert.equal(source.list({}).length, 1, 'the existing asset stays')
  assert.equal(source.presetList().length, 0, 'new local migration presets must roll back')
  const locallyNamed = encodeAssetPack({ assets: [], presets: [
    { kind: 'text', name: '先到先得', protocol: 'chat', base: 'https://example.test/v1', model: 'first-model' },
  ] })
  assert.equal(source.importPack(locallyNamed).presets, 1)
  const duplicateNamed = encodeAssetPack({ assets: [], presets: [
    { kind: 'text', name: '先到先得', protocol: 'chat', base: 'https://example.test/v1', model: 'second-model' },
  ] })
  assert.equal(source.importPack(duplicateNamed, failing).presets, 0)
  assert.equal(source.presetList()[0].model, 'first-model')
  const target = assets(join(dirname(file), 'rollback-target.sqlite'))
  const aiFile = join(dirname(file), 'rollback-ai.sqlite')
  const { generation } = await import('../desktop/generation.mjs')
  const vault = { isEncryptionAvailable: () => true, encryptString: () => Buffer.from('x'), decryptString: () => '' }
  const ai = generation(aiFile, vault, () => {})
  assert.equal(target.importPack(pack, ai).assets, 1)
  assert.equal(ai.presets().length, 1)
  assert.equal(target.importPack(pack).assets, 0)
  assert.equal(ai.presets().length, 1)
  target.close()
  source.close()
  ai.close()
})

test('asset export strips internal preset fields and handles media larger than the manifest limit', async t => {
  const { store, file } = await setup(t)
  const { DatabaseSync } = await import('node:sqlite')
  const direct = new DatabaseSync(file)
  direct.prepare('INSERT INTO presets(id,kind,name,value) VALUES(?,?,?,?)').run('dirty-preset', 'text', '本机预设',
    JSON.stringify({ kind: 'text', name: '本机预设', protocol: 'chat', base: 'https://example.test/v1', model: 'm',
      encrypted: 'synthetic-ciphertext', credentialId: 'synthetic-credential', hasKey: true }))
  direct.close()
  const exported = store.exportPack()
  const exportedText = exported.toString('latin1')
  assert.ok(!exportedText.includes('synthetic-ciphertext') && !exportedText.includes('synthetic-credential') && !exportedText.includes('hasKey'))
  const headLength = exported.readUInt32LE(8)
  const manifest = JSON.parse(exported.subarray(12, 12 + headLength).toString('utf8'))
  assert.deepEqual(manifest.presets[0], { kind: 'text', name: '本机预设', protocol: 'chat', base: 'https://example.test/v1', model: 'm' })

  // A valid PNG larger than the 2 MB manifest ceiling must still export and
  // import because the media bytes belong after the JSON header.
  const { deflateSync } = await import('node:zlib')
  const width = 1200, height = 1200
  const rows = Buffer.alloc((width * 4 + 1) * height)
  const noise = randomBytes(width * height * 4)
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0
    noise.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  const { crc32 } = await import('node:zlib')
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const large = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
  assert.ok(large.length > 2 * 1024 * 1024)
  const added = store.add({ name: 'large.png', original: large, thumb: png, width: 256, height: 256, signature })
  const pack = store.exportPack()
  const largeHead = pack.readUInt32LE(8)
  assert.ok(largeHead < 8192)
  assert.equal(pack.length, 12 + largeHead + large.length + png.length + exported.length - 12 - headLength)
  const decoded = decodeAssetPack(pack)
  assert.ok(decoded.assets.find(item => item.id === added.asset.id).originalBytes.equals(large))
  const targetFile = join(dirname(file), 'large-target.sqlite')
  const target = assets(targetFile)
  assert.equal(target.importPack(pack).assets, 1)
  assert.ok(Buffer.from(target.asset(added.asset.id, 'original').bytes).equals(large))
  target.close()
})

test('migration presets reject non-HTTPS, credential-bearing and mismatched provider metadata', async t => {
  const { store } = await setup(t)
  const presets = [
    { kind: 'text', name: '明文地址', protocol: 'chat', base: 'http://example.test/v1', model: 'text-model' },
    { kind: 'text', name: '带账号地址', protocol: 'chat', base: 'https://user:pass@example.test/v1', model: 'text-model' },
    { kind: 'image', name: '错误协议', protocol: 'chat', base: 'https://example.test/v1', model: 'image-model' },
  ]
  assert.throws(() => encodeAssetPack({ assets: [], presets: presets.slice(2) }), /无效的模型预设/)
  const { generation } = await import('../desktop/generation.mjs')
  const aiFile = join(tmpdir(), 'promptnest-invalid-preset-' + randomUUID() + '.sqlite')
  const vault = { isEncryptionAvailable: () => true, encryptString: () => Buffer.from('x'), decryptString: () => '' }
  const ai = generation(aiFile, vault, () => {})
  t.after(async () => { ai.close(); await rm(aiFile, { force: true }) })
  for (const preset of presets.slice(0, 2)) assert.throws(() => ai.importPreset(preset), /HTTPS|账号|完整/)
  assert.deepEqual(ai.presets(), [])
})

test('asset library accepts only image/video media and bounded metadata', async t => {
  const { store } = await setup(t)
  assert.throws(() => store.add({ name: 'bad.bin', original: Buffer.alloc(32, 7), thumb: png, width: 10, height: 10, signature }), /仅支持/)
  assert.throws(() => store.add({ name: 'x.png', original: png, thumb: Buffer.from('bad'), width: 10, height: 10, signature }), /缩略图/)
  assert.throws(() => store.add({ name: 'x.png', original: png, thumb: png, width: 10, height: 10, signature, tags: ['\n'] }), /元数据/)
})

test('migration presets contain only public connection fields and require a local credential before use', async t => {
  const { store } = await setup(t)
  const secret = randomBytes(32).toString('hex')
  const result = store.add({ name: 'imported.png', original: png, thumb: png, width: 256, height: 256, signature })
  const pack = encodeAssetPack({ assets: [{ ...result.asset, originalBytes: png, thumbBytes: png }], presets: [
    { kind: 'text', name: '迁移文字', protocol: 'chat', base: 'https://example.test/v1', model: 'text-model' },
    { kind: 'image', name: '迁移图片', protocol: 'agnesImage', base: 'https://apihub.agnes-ai.com/v1', model: 'agnes-image-2.5-flash', site: 'com' },
  ] })
  assert.ok(!pack.toString('latin1').includes(secret))
  assert.ok(!pack.toString('latin1').includes('encrypted'))
  const { generation } = await import('../desktop/generation.mjs')
  const aiFile = join(tmpdir(), 'promptnest-import-' + randomUUID() + '.sqlite')
  const entries = new Map()
  const vault = { isEncryptionAvailable: () => true, encryptString: value => {
    const handle = randomUUID(); entries.set(handle, value); return Buffer.from(handle)
  }, decryptString: bytes => entries.get(bytes.toString()) }
  const ai = generation(aiFile, vault, () => {})
  t.after(async () => { ai.close(); await rm(aiFile, { force: true }) })
  const imported = store.importPack(pack, ai)
  assert.equal(imported.presets, 2)
  assert.equal(imported.missingCredentials.length, 2)
  const presets = ai.presets()
  assert.equal(presets.length, 2)
  for (const preset of presets) {
    assert.equal(preset.hasKey, false)
    assert.equal(Object.hasOwn(preset, 'encrypted'), false)
    assert.equal(Object.hasOwn(preset, 'credentialId'), false)
  }
  assert.deepEqual(ai.configList(), {})
  assert.equal(ai.history().length, 0)
  const textPreset = presets.find(preset => preset.kind === 'text')
  const imagePreset = presets.find(preset => preset.kind === 'image')
  assert.throws(() => ai.usePreset(textPreset.id), /本机 API 密钥/)
  assert.throws(() => ai.usePreset(imagePreset.id), /本机 API 密钥/)
  assert.deepEqual(ai.configList(), {})

  const supplied = randomBytes(32).toString('hex')
  const saved = ai.savePreset({ kind: 'text', protocol: 'chat', base: 'https://example.test/v1', model: 'text-model',
    key: supplied, presetId: textPreset.id, presetName: '迁移文字' }).text
  assert.equal(saved.presetId, textPreset.id)
  const repaired = ai.presets().find(preset => preset.id === textPreset.id)
  assert.equal(repaired.hasKey, true)
  assert.equal(Object.hasOwn(repaired, 'encrypted'), false)
  assert.equal(Object.hasOwn(repaired, 'credentialId'), false)
  const exported = ai.exportPresets()
  const exportedText = JSON.stringify(exported)
  assert.equal(exportedText.includes(supplied), false)
  assert.equal(exportedText.includes('encrypted'), false)
  assert.equal(exportedText.includes('credentialId'), false)
  assert.equal(exportedText.includes('hasKey'), false)
  assert.deepEqual(exported.find(preset => preset.name === '迁移文字'), {
    kind: 'text', name: '迁移文字', protocol: 'chat', base: 'https://example.test/v1', model: 'text-model',
  })
  assert.doesNotThrow(() => ai.usePreset(textPreset.id))

  const localPreset = ai.importPreset({ kind: 'text', name: '本机免密', protocol: 'chat',
    base: 'http://127.0.0.1:3456/v1', model: 'local-model' })
  assert.equal(localPreset.needsCredential, true)
  assert.doesNotThrow(() => ai.usePreset(localPreset.id))
  assert.equal(ai.configList().text.base, 'http://127.0.0.1:3456/v1')
})

test('asset pack export combines model presets by public kind and name without leaking credentials', async t => {
  const { store } = await setup(t)
  const secret = randomBytes(32).toString('hex')
  store.importPack(encodeAssetPack({ assets: [], presets: [
    { kind: 'text', name: '重复预设', protocol: 'chat', base: 'https://old.example/v1', model: 'old' },
  ] }))
  const exported = store.exportPack([
    { kind: 'text', name: '重复预设', protocol: 'chat', base: 'https://new.example/v1', model: 'new' },
    { kind: 'image', name: '产品生图', protocol: 'images', base: 'https://image.example/v1', model: 'image-model' },
  ])
  const text = exported.toString('latin1')
  assert.equal(text.includes(secret), false)
  assert.equal(text.includes('encrypted'), false)
  assert.equal(text.includes('credentialId'), false)
  assert.equal(text.includes('hasKey'), false)
  const decoded = decodeAssetPack(exported)
  assert.equal(decoded.presets.length, 2)
  assert.equal(decoded.presets.find(preset => preset.kind === 'text').base, 'https://new.example/v1')
  assert.equal(decoded.presets.find(preset => preset.kind === 'image').model, 'image-model')
})

test('asset list sorts by date, name and size and ignores unknown sorts', async t => {
  const { store } = await setup(t)
  const wide = store.add({ name: '乙-宽.png', original: png, thumb: png, width: 400, height: 200, tags: ['横'] }).asset
  const tall = store.add({ name: '甲-竖.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png,
    width: 200, height: 400, tags: ['竖'] }).asset
  const square = store.add({ name: '丙-方.png', original: Buffer.concat([png, Buffer.from([1, 2, 3])]), thumb: png,
    width: 300, height: 300, tags: ['方'] }).asset
  assert.deepEqual(store.list({ sort: 'newest' }).map(row => row.id), [square.id, tall.id, wide.id])
  assert.deepEqual(store.list({ sort: 'oldest' }).map(row => row.id), [wide.id, tall.id, square.id])
  assert.deepEqual(store.list({ sort: 'name' }).map(row => row.name), ['丙-方.png', '甲-竖.png', '乙-宽.png'])
  assert.deepEqual(store.list({ sort: 'largest' }).map(row => row.id), [square.id, tall.id, wide.id])
  assert.deepEqual(store.list({ sort: 'smallest' }).map(row => row.id), [wide.id, tall.id, square.id])
  assert.deepEqual(store.list({ sort: 'nonsense' }).map(row => row.id), store.list({}).map(row => row.id))
  assert.equal(store.list({ sort: 'name' })[0].name, '丙-方.png')
})

test('asset list filters by orientation and requires every requested tag', async t => {
  const { store } = await setup(t)
  const wide = store.add({ name: '宽.png', original: png, thumb: png, width: 400, height: 200, tags: ['暖色', '封面'] }).asset
  const tall = store.add({ name: '高.png', original: Buffer.concat([png, Buffer.from([1])]), thumb: png,
    width: 200, height: 400, tags: ['暖色'] }).asset
  const square = store.add({ name: '方.png', original: Buffer.concat([png, Buffer.from([2])]), thumb: png,
    width: 300, height: 300, tags: ['暖色', '封面', '夜景'] }).asset
  assert.deepEqual(store.list({ orientation: 'landscape' }).map(row => row.id), [wide.id])
  assert.deepEqual(store.list({ orientation: 'portrait' }).map(row => row.id), [tall.id])
  assert.deepEqual(store.list({ orientation: 'square' }).map(row => row.id), [square.id])
  assert.equal(store.list({ orientation: 'diagonal' }).length, 3)
  assert.deepEqual(store.list({ tag: '暖色', tags: ['封面'] }).map(row => row.id).sort(), [wide.id, square.id].sort())
  assert.deepEqual(store.list({ tags: ['封面', '夜景'] }).map(row => row.id), [square.id])
  assert.equal(store.list({ tags: ['封面', '没有这个标签'] }).length, 0)
  assert.equal(store.list({ tag: '暖色', orientation: 'landscape' }).length, 1)
  assert.equal(store.list({ tag: '暖色', tags: ['暖色', '暖色'] }).length, 3, 'duplicate tags collapse')
  assert.equal(store.list({ tags: 'not-an-array' }).length, 3, 'malformed tags are ignored')
})

test('asset sort helper is deterministic and keeps newest order for ties', () => {
  const at = (id, date, name, size) => ({ id, created_at: date, updated_at: date, name, size })
  const rows = [at('b', '2025-01-01T00:00:00.000Z', 'B', 10), at('a', '2025-01-01T00:00:00.000Z', 'A', 10)]
  assert.deepEqual([...rows].sort(sortAssets('newest')).map(row => row.id), ['a', 'b'])
  assert.deepEqual([...rows].sort(sortAssets('smallest')).map(row => row.id), ['a', 'b'])
  assert.deepEqual([...rows].sort(sortAssets('unknown')).map(row => row.id), ['a', 'b'])
})
