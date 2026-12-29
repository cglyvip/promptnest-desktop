import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { agnesImageModels, agnesSites, agnesVideoModels, flash } from '../src/agnes.mjs'
import { credentialProvider } from '../desktop/credentials.mjs'
import { build, prepare, profile } from '../desktop/inference.mjs'

function vault() {
  const values = new Map()
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) { const id = randomUUID(); values.set(id, value); return Buffer.from(id) },
    decryptString(bytes) { return values.get(bytes.toString()) },
  }
}

test('Agnes credential pools rotate per site and keep domestic/international keys isolated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-credentials-'))
  const db = new DatabaseSync(join(root, 'generation.sqlite'))
  db.exec('CREATE TABLE profiles(kind TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE jobs(id TEXT PRIMARY KEY, summary TEXT NOT NULL)')
  const provider = credentialProvider(db, vault())
  t.after(async () => { db.close(); await rm(root, { recursive: true, force: true }) })

  const comA = provider.add({ site: 'com', label: '国际 A', key: 'com-key-a' })
  const comB = provider.add({ site: 'com', label: '国际 B', key: 'com-key-b' })
  const cnA = provider.add({ site: 'cn', label: '国内 A', key: 'cn-key-a' })
  const video = { kind: 'video', protocol: 'agnes', site: 'com', base: agnesSites.com.base, model: flash.model,
    credentialIds: [comA.id, comB.id], key: '' }
  provider.save(video)
  const savedVideo = JSON.parse(db.prepare('SELECT value FROM profiles WHERE kind=?').get('video').value)
  const first = provider.request(provider.resolve(savedVideo))
  assert.equal(first.credentialId, comA.id)
  assert.equal(first.site, 'com')

  const image = { kind: 'image', protocol: 'agnesImage', site: 'cn', base: agnesSites.cn.base,
    model: agnesImageModels[0], credentialIds: [cnA.id], key: '' }
  provider.save(image)
  const savedImage = JSON.parse(db.prepare('SELECT value FROM profiles WHERE kind=?').get('image').value)
  const imageRequest = provider.request(provider.resolve(savedImage))
  assert.equal(imageRequest.site, 'cn')
  assert.equal(imageRequest.credentialId, cnA.id)
  const second = provider.request(provider.resolve(savedVideo))
  assert.equal(second.credentialId, comB.id)
  assert.equal(second.site, 'com')
  assert.throws(() => provider.remove(comA.id), /轮换池/)
  assert.deepEqual(savedVideo.credentialIds, [comA.id, comB.id])
  assert.deepEqual(savedImage.credentialIds, [cnA.id])
})

test('Agnes image profiles accept both free Flash models and reject a video model', () => {
  const v = vault()
  for (const model of agnesImageModels) {
    assert.doesNotThrow(() => profile({ kind: 'image', protocol: 'agnesImage', site: 'com', base: agnesSites.com.base, model, key: 'image-key' }, null, v))
  }
  assert.throws(() => profile({ kind: 'image', protocol: 'agnesImage', site: 'com', base: agnesSites.com.base, model: flash.model, key: 'image-key' }, null, v), /图片模型/)
})

test('Agnes video profiles accept the free model on either independent site', () => {
  const v = vault()
  for (const site of Object.keys(agnesSites)) {
    for (const model of agnesVideoModels) {
      assert.doesNotThrow(() => profile({ kind: 'video', protocol: 'agnes', site, base: agnesSites[site].base, model, key: 'video-key' }, null, v))
    }
  }
})

test('Agnes Image Flash builds the documented JSON payload for generation and reference-image editing', () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const config = { kind: 'image', protocol: 'agnesImage', model: agnesImageModels[0] }
  const generated = prepare(config, { prompt: '山间清晨', size: '', ratio: '', first: null })
  assert.deepEqual(build(config, generated, {}), {
    model: agnesImageModels[0], prompt: '山间清晨', size: '1K', ratio: '1:1', return_base64: true,
  })
  const edited = prepare(config, { prompt: '保留构图并增加暖光', size: '2K', ratio: '3:2', first: png })
  assert.deepEqual(build(config, edited, { first: png }), {
    model: agnesImageModels[0], prompt: '保留构图并增加暖光', size: '2K', ratio: '3:2',
    extra_body: { image: ['data:image/png;base64,iVBORw0KGgo='], response_format: 'b64_json' }, return_base64: true,
  })
})

