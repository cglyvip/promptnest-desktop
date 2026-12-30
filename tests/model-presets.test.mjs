import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { credentialProvider } from '../desktop/credentials.mjs'
import { agnesSites, flash } from '../src/agnes.mjs'

function fixture(t, seed) {
  const secrets = new Map()
  const vault = {
    isEncryptionAvailable: () => true,
    encryptString(value) { const id = randomUUID(); secrets.set(id, value); return Buffer.from(id) },
    decryptString(bytes) { return secrets.get(bytes.toString()) },
  }
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE profiles(kind TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE jobs(id TEXT PRIMARY KEY,summary TEXT NOT NULL)')
  t.after(() => db.close())
  seed?.(db, vault)
  const provider = credentialProvider(db, vault)
  const current = (kind = 'text') => JSON.parse(db.prepare('SELECT value FROM profiles WHERE kind=?').get(kind).value)
  const keyOf = config => vault.decryptString(Buffer.from(provider.resolve(config).encrypted, 'base64'))
  return { db, vault, provider, current, keyOf }
}
const text = { kind: 'text', protocol: 'chat', base: 'https://models.example/v1', model: 'writer', key: 'test-writer-key' }

test('Single-model upgrades preserve the current model and encrypted key as a named preset exactly once', t => {
  const { provider, current, keyOf, db, vault } = fixture(t, (db, vault) => {
    db.prepare('INSERT INTO profiles(kind,value) VALUES(?,?)').run('text', JSON.stringify({
      ...text, key: undefined, encrypted: vault.encryptString(text.key).toString('base64'), revision: 'old-revision',
    }))
  })
  const list = provider.presetList()
  assert.equal(list.length, 1)
  assert.equal(list[0].model, text.model)
  assert.equal(list[0].hasKey, true)
  assert.equal(current().presetId, list[0].id)
  assert.equal(current().revision, 'old-revision')
  assert.equal(keyOf(current()), text.key)
  assert.ok(!JSON.stringify(list).includes(text.key))
  assert.ok(!JSON.stringify(list).includes(current().encrypted))
  provider.removePreset(list[0].id)
  assert.equal(current().presetId, undefined)
  assert.equal(keyOf(current()), text.key)
  assert.deepEqual(credentialProvider(db, vault).presetList(), [])
})

test('Named text configurations restore their own model/key pair, reuse only the same base, and invalidate stale revisions', t => {
  const { provider, current, keyOf } = fixture(t)
  provider.savePreset({ ...text, presetName: '日常写作' })
  const first = current()
  provider.savePreset({ ...text, model: 'vision', key: 'test-vision-key', presetName: '图片理解' }, first)
  const second = current()
  assert.notEqual(first.presetId, second.presetId)
  assert.equal(provider.presetList().length, 2)
  provider.usePreset(first.presetId)
  assert.equal(current().model, 'writer')
  assert.equal(keyOf(current()), 'test-writer-key')
  assert.notEqual(current().revision, first.revision)
  provider.usePreset(second.presetId)
  assert.equal(current().model, 'vision')
  assert.equal(keyOf(current()), 'test-vision-key')
  provider.savePreset({ ...text, model: 'vision-fast', key: '', presetName: '快速看图' }, current())
  assert.equal(keyOf(current()), 'test-vision-key')
  const before = current()
  assert.throws(() => provider.savePreset({ ...text, base: 'https://another.example/v1', key: '', presetName: '其他服务' }, before), /密钥/)
  assert.deepEqual(current(), before)
  assert.equal(provider.presetList().length, 3)
})

test('Updating an active preset is atomic and explicit updates reuse that preset instead of an unrelated active service', t => {
  const { provider, current, keyOf } = fixture(t)
  provider.savePreset({ ...text, presetName: '写作' })
  const first = current()
  provider.save({ ...text, model: 'writer-updated', key: '', presetId: first.presetId }, first)
  assert.equal(current().presetId, first.presetId)
  assert.equal(provider.presetList()[0].model, 'writer-updated')
  provider.savePreset({ ...text, base: 'https://second.example/v1', model: 'other', key: 'test-other-key', presetName: '另一服务' }, current())
  const other = current()
  provider.savePreset({ ...text, model: 'writer-final', key: '', presetId: first.presetId, presetName: '写作新版' }, other)
  assert.equal(keyOf(current()), 'test-writer-key')
  assert.equal(current().presetName, '写作新版')
  assert.equal(provider.presetList().length, 2)
  const before = current()
  assert.throws(() => provider.savePreset({ ...text, presetName: '另一服务' }, before), /同名/)
  assert.throws(() => provider.save({ ...text, presetId: other.presetId }, before), /配置已变化/)
  assert.deepEqual(current(), before)
})

test('Preset names, identities and public metadata cannot expose a supplied key or arbitrary config fields', t => {
  const { provider } = fixture(t)
  for (const presetName of ['', 'x'.repeat(49), 'line\nname', 'hidden\u200bname', 'test-writer-key']) {
    assert.throws(() => provider.savePreset({ ...text, presetName }), /名称/)
  }
  assert.throws(() => provider.savePreset({ ...text, kind: 'unknown', presetName: '错误类型' }), /类型/)
  assert.throws(() => provider.savePreset({ ...text, presetId: 'missing', presetName: '缺失' }), /找不到/)
  assert.throws(() => provider.usePreset('missing'), /找不到/)
  assert.throws(() => provider.removePreset('missing'), /找不到/)
  provider.savePreset({ ...text, presetName: '安全元信息', privateField: text.key })
  const metadata = provider.presetList()[0]
  assert.equal(metadata.privateField, undefined)
  assert.equal(metadata.key, undefined)
  assert.equal(metadata.encrypted, undefined)
  assert.equal(metadata.hasKey, true)
})

test('Agnes presets pin independent credential pools and prevent deletion of referenced credentials', t => {
  const { db, provider, current } = fixture(t)
  const com = provider.add({ site: 'com', label: '国际测试', key: 'test-com-key' })
  const cn = provider.add({ site: 'cn', label: '国内测试', key: 'test-cn-key' })
  const video = { kind: 'video', protocol: 'agnes', model: flash.model, key: '' }
  provider.savePreset({ ...video, site: 'com', base: agnesSites.com.base, credentialIds: [com.id], presetName: '国际视频' })
  const first = current('video')
  provider.savePreset({ ...video, site: 'cn', base: agnesSites.cn.base, credentialIds: [cn.id], presetName: '国内视频' }, provider.resolve(first))
  provider.usePreset(first.presetId)
  assert.deepEqual(current('video').credentialIds, [com.id])
  assert.equal(provider.request(provider.resolve(current('video'))).credentialId, com.id)
  db.prepare('DELETE FROM profiles WHERE kind=?').run('video')
  assert.throws(() => provider.remove(com.id), /模型配置/)
  provider.removePreset(first.presetId)
  assert.doesNotThrow(() => provider.remove(com.id))
  assert.throws(() => provider.remove(cn.id), /模型配置/)
})

test('An invalid Agnes preset cannot insert a key or replace the active profile before validation completes', t => {
  const { provider, current } = fixture(t)
  const key = provider.add({ site: 'com', label: '共享测试凭证', key: 'test-shared-key' })
  const video = { kind: 'video', protocol: 'agnes', model: flash.model, site: 'com', base: agnesSites.com.base, credentialIds: [key.id], key: '' }
  provider.savePreset({ ...video, presetName: '已保存' })
  const before = current('video')
  assert.throws(() => provider.savePreset({ ...video, key: 'test-new-key', credentialLabel: '共享测试凭证', presetName: '无法保存' }, provider.resolve(before)), /同名凭证/)
  assert.deepEqual(current('video'), before)
  assert.equal(provider.presetList().length, 1)
  assert.equal(provider.list().length, 1)
})

for (const action of ['save', 'savePreset']) {
  for (const selection of [{ credentialIds: [] }, { credentialId: '' }]) {
    test(`Agnes ${action} replaces an explicitly empty ${Object.keys(selection)[0]} with only the new credential`, t => {
      const { provider, current, keyOf } = fixture(t)
      const old = provider.add({ site: 'com', label: '原凭证', key: 'test-old-pool-key' })
      const video = { kind: 'video', protocol: 'agnes', model: flash.model, site: 'com', base: agnesSites.com.base }
      provider.savePreset({ ...video, credentialIds: [old.id], key: '', presetName: '原视频配置' })
      const before = current('video')
      provider[action]({ ...video, ...selection, key: 'test-replacement-key', presetName: '新视频配置' }, provider.resolve(before))
      const after = current('video')
      assert.equal(after.credentialIds.length, 1)
      assert.ok(!after.credentialIds.includes(old.id))
      assert.equal(keyOf(after), 'test-replacement-key')
      assert.equal(provider.request(provider.resolve(after)).credentialId, after.credentialIds[0])
      assert.equal(provider.list().length, 2)
      provider.usePreset(before.presetId)
      assert.deepEqual(current('video').credentialIds, action === 'save' ? after.credentialIds : [old.id])
    })
  }

  test(`Agnes ${action} preserves inherited credentials when the selection fields are omitted`, t => {
    const { provider, current, keyOf } = fixture(t)
    const old = provider.add({ site: 'com', label: '原凭证', key: 'test-inherited-key' })
    const video = { kind: 'video', protocol: 'agnes', model: flash.model, site: 'com', base: agnesSites.com.base }
    provider.savePreset({ ...video, credentialIds: [old.id], key: '', presetName: '原视频配置' })
    provider[action]({ ...video, key: '', presetName: '沿用视频配置' }, provider.resolve(current('video')))
    assert.deepEqual(current('video').credentialIds, [old.id])
    assert.equal(keyOf(current('video')), 'test-inherited-key')
    provider[action]({ ...video, key: 'test-added-key', presetName: '追加视频配置' }, provider.resolve(current('video')))
    const after = current('video')
    assert.equal(after.credentialIds.length, 2)
    assert.equal(after.credentialIds[0], old.id)
    assert.equal(provider.list().length, 2)
  })
}
