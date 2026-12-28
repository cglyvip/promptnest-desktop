import { test } from 'node:test'
import assert from 'node:assert/strict'
import { davAccount, parseListing } from '../desktop/webdav.mjs'
import { openLocal } from '../desktop/storage.mjs'
import { synchronizer } from '../desktop/sync.mjs'
import { allDocuments, stageDocuments, getDocument } from '../src/replica.mjs'
import { makeBackup } from '../src/workspace.mjs'
import { MAX_BATCH, newId } from '../src/domain.mjs'
import { toLibrary, fromLibrary, makeShot } from '../src/shot.mjs'
import { davServer } from './dav-server.mjs'
const vault = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() }
const account = ({ url, username, password }) => ({ mode: 'webdav', url, username, password })

async function setup(t) {
  const server = await davServer()
  t.mock.method(globalThis, 'fetch', server.fetch)
  t.after(server.close)
  const client = () => {
    const db = openLocal(':memory:', { examples: false })
    const sync = synchronizer(db, vault, () => {})
    t.after(() => { sync.close(); db.close() })
    const put = doc => db.commit({ ...db.state, replica: stageDocuments(db.state.replica, [doc]) })
    const get = id => getDocument(db.state.replica, id)
    const exchange = async () => { await sync.run(); assert.equal(sync.status().error, '') }
    return { db, sync, put, get, exchange }
  }
  return { server, client, config: account(server) }
}

test('WebDAV validates namespaced multistatus, paths and non-DAV responses', () => {
  const id = '237dc553-0e9d-4993-8e4b-5f2ec217963f'
  const url = 'https://promptnest.test/dav/a%20b/'
  const row = (name, props = '') => '<response><href>' + name + '</href>' + props + '</response>'
  const body = '<multistatus xmlns="DAV:">' + row('/dav/a%20b/', '<propstat><prop><resourcetype><collection/></resourcetype></prop></propstat>') +
    row(url + id + '.json') + row('notes.txt') + row('other/' + id + '.json') + '</multistatus>'
  assert.deepEqual([...parseListing(body, url)], [id])
  const denied = body.replace('</propstat>', '<status>HTTP/1.1 403 Forbidden</status></propstat>')
  for (const value of [denied, body.replace('promptnest.test', 'other.test'), body.slice(0, -7), '<html>sign in</html>', '<!DOCTYPE x>' + body, '<multistatus xmlns="DAV:"/>']) {
    assert.throws(() => parseListing(value, url), /WebDAV/)
  }
})

test('WebDAV read-only probe, failed auth, address binding and private credential storage', async t => {
  const { server, client, config } = await setup(t)
  const a = client()
  for (const suffix of ['?', '#', '%ZZ', 'PromptNest.library/', 'PromptNest%2Elibrary']) {
    await assert.rejects(a.sync.testWebdav({ ...config, url: config.url + suffix }), /目录/)
  }
  await a.sync.testWebdav(config)
  assert.deepEqual(server.calls, ['PROPFIND'])
  assert.equal(a.db.config.mode, 'local')
  await assert.rejects(a.sync.configure({ ...config, password: 'incorrect' }), /401/)
  assert.equal(a.db.config.mode, 'local')
  await a.sync.configure(config)
  assert.equal(server.created, false)
  await a.exchange()
  assert.equal(server.created, true)
  const saved = a.db.config
  await a.sync.configure({ ...config, password: '' })
  assert.equal(a.db.config.encrypted, saved.encrypted)
  assert.ok(!JSON.stringify(a.sync.status()).includes(saved.encrypted))
  assert.ok(!JSON.stringify(makeBackup(a.db.state)).includes(config.password))
  for (const override of [{ url: 'https://other.test/' }, { username: 'other' }, { username: 'a:b' }, { url: 'http://example.com' }]) {
    assert.throws(() => davAccount({ ...config, password: '', ...override }, saved, vault))
  }
  await assert.rejects(a.sync.configure({ mode: 'server', url: config.url, secret: '' }), /密钥/)
  await a.sync.configure({ mode: 'local' })
  assert.ok(!a.db.config.encrypted && !a.db.config.previous.encrypted)
})

test('WebDAV shot round trip, history, offline edit conflict, deletion and restore', async t => {
  const { server, client, config } = await setup(t)
  const a = client(), b = client()
  const doc = toLibrary({ ...makeShot(), stage: 2, incoming: '向左' })
  await a.sync.configure(config)
  a.put(doc)
  await a.exchange()
  await b.sync.configure(config)
  await b.exchange()
  assert.equal(fromLibrary(b.get(doc.id)).incoming, '向左')
  const edit = toLibrary({ ...fromLibrary(doc), light: '右侧光' }, doc)
  b.put(edit)
  await b.exchange()
  await a.exchange()
  assert.deepEqual(a.get(doc.id), edit)
  const previousReads = server.calls.filter(x => x === 'GET').length
  await a.exchange()
  assert.equal(server.calls.filter(x => x === 'GET').length, previousReads)
  const deleted = { ...edit, deletedAt: new Date().toISOString() }
  b.put(deleted)
  await b.exchange()
  await a.exchange()
  assert.ok(a.get(doc.id).deletedAt)
  a.put(edit)
  await a.exchange()
  await b.exchange()
  assert.equal(b.get(doc.id).deletedAt, null)
  server.failed = 503
  a.put(toLibrary({ ...fromLibrary(edit), scene: '一号站台' }, edit))
  await a.sync.run()
  assert.equal(a.sync.status().pending, 1)
  assert.match(a.sync.status().error, /503/)
  server.failed = 0
  b.put(toLibrary({ ...fromLibrary(edit), scene: '二号站台' }, edit))
  await b.exchange()
  await a.exchange()
  await b.exchange()
  assert.deepEqual(a.db.state.replica.known, b.db.state.replica.known)
  const docs = allDocuments(b.db.state.replica)
  assert.equal(docs.length, 2)
  assert.equal(docs.filter(d => d.conflictOf === doc.id).length, 1)
  assert.deepEqual(docs.map(d => d.studio.scene).sort(), ['一号站台', '二号站台'])
})

test('WebDAV lost write acknowledgement, authentication and write failures, missing files never discard local changes', async t => {
  const { server, client, config } = await setup(t)
  const a = client()
  await a.sync.configure(config)
  const doc = toLibrary(makeShot())
  a.put(doc)
  server.dropAck = true
  await a.sync.run()
  assert.equal(server.files.size, 1)
  assert.equal(a.sync.status().pending, 1)
  const next = toLibrary({ ...fromLibrary(doc), light: '新光线' }, doc)
  a.put(next)
  await a.exchange()
  assert.deepEqual(a.get(doc.id), next)
  assert.equal(server.files.size, 2)
  assert.equal(server.calls.filter(method => method === 'PUT').length, 2)
  a.put(toLibrary(makeShot('product')))
  for (const status of [401, 429, 302]) {
    server.failed = status
    await a.sync.run()
    assert.match(a.sync.status().error, new RegExp(String(status)))
    assert.equal(a.sync.status().pending, 1)
  }
  server.failed = 0
  server.denyWrite = true
  await a.sync.run()
  assert.match(a.sync.status().error, /403/)
  server.denyWrite = false
  await a.exchange()
  server.files.clear()
  await a.sync.run()
  assert.match(a.sync.status().error, /下载完整/)
  assert.deepEqual(a.get(doc.id), next)
  server.created = false
  await a.sync.run()
  assert.equal(server.created, false)
  assert.match(a.sync.status().error, /移走/)
})

test('WebDAV configuration waits for the read-only probe before switching connections', async t => {
  const { server, client, config } = await setup(t)
  const a = client()
  await a.sync.configure(config)
  await a.exchange()
  a.put(toLibrary(makeShot()))
  const requests = server.calls.length
  const save = a.sync.configure({ ...config, password: '' })
  await a.sync.run()
  await assert.rejects(a.sync.configure({ mode: 'local' }), /正在同步/)
  await save
  assert.deepEqual(server.calls.slice(requests), ['PROPFIND'])
  assert.equal(a.sync.status().pending, 1)
  await a.exchange()
  assert.equal(server.files.size, 1)
})

test('WebDAV multiple batches converge and incomplete remote history blocks new uploads', async t => {
  const { server, client, config } = await setup(t)
  const a = client(), b = client()
  await a.sync.configure(config)
  const docs = Array.from({ length: MAX_BATCH * 2 + 1 }, () => toLibrary(makeShot()))
  for (const doc of docs) a.put(doc)
  await a.exchange()
  assert.equal(server.files.size, docs.length)
  await b.sync.configure(config)
  await b.exchange()
  for (const doc of docs) assert.deepEqual(b.get(doc.id), doc)
  const next = toLibrary(makeShot())
  const orphan = newId()
  const path = orphan + '.json'
  server.files.set(path, JSON.stringify({ version: 1, opId: orphan, parent: newId(), doc: docs[0] }))
  b.put(next)
  const requests = server.calls.length
  await b.sync.run()
  assert.match(b.sync.status().error, /缺少关联文件/)
  assert.equal(server.calls.slice(requests).includes('PUT'), false)
  assert.equal(b.sync.status().pending, 1)
  assert.deepEqual(b.get(next.id), next)
  server.files.delete(path)
  await b.exchange()
  await a.exchange()
  assert.deepEqual(a.get(next.id), next)
})

test('WebDAV a divergent file with the same operation ID cannot acknowledge or replace a pending edit', async t => {
  const { server, client, config } = await setup(t)
  const a = client()
  await a.sync.configure(config)
  const doc = toLibrary(makeShot())
  a.put(doc)
  server.dropAck = true
  await a.sync.run()
  const [name, original] = [...server.files][0]
  const conflict = JSON.parse(original)
  conflict.doc.title = '外部修改'
  const changed = JSON.stringify(conflict)
  server.files.set(name, changed)
  await a.sync.run()
  assert.match(a.sync.status().error, /内容不同/)
  assert.equal(a.sync.status().pending, 1)
  assert.equal(server.files.get(name), changed)
  assert.deepEqual(a.get(doc.id), doc)
  server.files.set(name, original)
  await a.exchange()
  assert.equal(a.sync.status().pending, 0)
  assert.deepEqual(a.get(doc.id), doc)
})
