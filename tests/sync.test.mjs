import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm, readdir, rename, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { once } from 'node:events'
import { savePrompt, blankContent, now } from '../src/domain.mjs'
import { createReplica, exchangeRequest, startExchange, finishExchange, getDocument, stageDocuments, allDocuments } from '../src/replica.mjs'
import { openService, createSyncServer } from '../server/service.mjs'
import { openLocal } from '../desktop/storage.mjs'
import { synchronizer } from '../desktop/sync.mjs'
import { prepareFolder, finishFolder, folderTransport } from '../desktop/folder.mjs'

const make = title => savePrompt(null, { ...blankContent('text'), title, content: '正文' })
const staged = (state, doc) => stageDocuments(state, [doc])
const titles = replica => allDocuments(replica).map(p => p.title).sort()
const pull = (server, client) => {
  const flight = startExchange(client)
  return finishExchange(flight, server.exchange(exchangeRequest(flight)))
}

test('server rejects wrong library, replays lost acknowledgements and preserves in-flight edits across retries', t => {
  const server = openService(':memory:')
  t.after(server.close)
  const doc = make('起点')
  const request = startExchange(staged(createReplica(), doc))
  const result = server.exchange(exchangeRequest(request))
  const retry = server.exchange(exchangeRequest(request))
  assert.deepEqual(result, retry)
  const modified = staged(request, savePrompt(doc, { ...doc, content: '更改' }))
  const finished = finishExchange(modified, retry)
  assert.equal(finished.pending[doc.id].baseRev, 1)
  const first = pull(server, finished)
  const other = pull(server, createReplica())
  assert.equal(getDocument(other, doc.id).content, '更改')
  const left = pull(server, staged(first, { ...doc, title: '左端' }))
  const right = pull(server, staged(other, { ...doc, title: '右端' }))
  assert.deepEqual(titles(right), ['右端', '左端'])
  assert.deepEqual(titles(pull(server, left)), titles(right))
  assert.equal(allDocuments(right).filter(p => p.conflictOf === doc.id).length, 1)
  assert.throws(() => server.exchange({ ...exchangeRequest(request), serverId: 'wrong-id' }))
  assert.throws(() => finishExchange(request, { ...result, acknowledgements: [] }))
})

test('sync batches paginate and soft deletion propagates with no ghost reappearing', t => {
  const server = openService(':memory:')
  t.after(server.close)
  const docs = Array.from({ length: 59 }, (_, i) => make('条目' + i))
  let sender = stageDocuments(createReplica(), docs)
  while (Object.keys(sender.pending).length) sender = pull(server, sender)
  let receiver = pull(server, createReplica())
  assert.equal(allDocuments(receiver).length, 24)
  receiver = pull(server, pull(server, receiver))
  assert.equal(allDocuments(receiver).length, 59)
  const deleted = { ...docs[0], deletedAt: now() }
  sender = pull(server, staged(sender, deleted))
  receiver = pull(server, receiver)
  assert.equal(getDocument(receiver, deleted.id).deletedAt, deleted.deletedAt)
  pull(server, staged(receiver, { ...deleted, deletedAt: null }))
  assert.equal(getDocument(pull(server, sender), deleted.id).deletedAt, null)
})

test('HTTP service authenticates requests and persists the same revisions after restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-transport-'))
  const filename = join(root, 'sync.sqlite')
  const secret = randomBytes(32).toString('hex')
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-' + randomUUID() : join(root, 'http.sock')
  let server
  async function start() {
    server = createSyncServer({ filename, secret })
    server.listen(socketPath)
    await once(server, 'listening')
  }
  async function close() {
    await new Promise(resolve => server.close(resolve))
  }
  t.after(async () => { if (server?.listening) await close(); await rm(root, { recursive: true, force: true }) })
  function post(body, key) {
    return new Promise((resolve, reject) => {
      const req = request({ socketPath, method: 'POST', path: '/v1/sync', agent: false, headers: { Authorization: 'Bearer ' + key } }, response => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { text += chunk })
        response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(text) }))
      })
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  }
  await start()
  const flight = startExchange(staged(createReplica(), make('HTTP 事务')))
  const body = exchangeRequest(flight)
  assert.equal((await post(body, '')).status, 401)
  assert.equal((await post({}, secret)).status, 400)
  const result = await post(body, secret)
  assert.equal(result.status, 200)
  await close()
  await start()
  assert.deepEqual(await post(body, secret), result)
  assert.deepEqual(titles(finishExchange(flight, result.data)), ['HTTP 事务'])

  // Drive the client and real server over an isolated HTTP socket without a public port.
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://example.test/v1/sync')
    assert.equal(options.redirect, 'error')
    const key = options.headers.Authorization.replace(/^Bearer /, '')
    const answer = await post(JSON.parse(options.body), key)
    return new Response(JSON.stringify(answer.data), { status: answer.status })
  })
  const db = openLocal(join(root, 'client.sqlite'), { examples: false })
  const vault = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: buffer => buffer.toString() }
  const sync = synchronizer(db, vault, () => {})
  try {
    await sync.configure({ mode: 'server', url: 'https://example.test', secret })
    await sync.run()
    assert.equal(sync.status().error, '')
    assert.deepEqual(titles(db.state.replica), ['HTTP 事务'])
    const next = make('带认证的双向同步')
    db.commit({ ...db.state, replica: staged(db.state.replica, next) })
    await sync.run()
    const peer = await post(exchangeRequest(startExchange(createReplica())), secret)
    assert.ok(peer.data.records.some(row => row.doc.id === next.id))
    assert.ok(!JSON.stringify(sync.status()).includes(secret))
    await sync.configure({ mode: 'server', url: 'https://example.test', secret: randomBytes(32).toString('hex') })
    await sync.run()
    assert.match(sync.status().error, /密钥/)
  } finally {
    sync.close()
    db.close()
  }
})

test('shared folder converges after disconnected edits, delayed cloud files, retry, and a second fork', async t => {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-folder-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = await prepareFolder(root)
  const send = folderTransport()
  const receive = folderTransport()
  async function exchange(replica, transfer) {
    const flight = startExchange(replica)
    return finishFolder(flight, await transfer(root, flight))
  }
  const doc = make('初稿')
  let a = startExchange(staged(createReplica(), doc))
  await send(root, a)
  a = await exchange(a, send)
  let b = await exchange(createReplica(), receive)
  assert.deepEqual(titles(b), ['初稿'])
  a = await exchange(staged(a, { ...doc, title: '甲' }), send)
  b = await exchange(staged(b, { ...doc, title: '乙' }), receive)
  a = await exchange(a, send)
  assert.deepEqual(a.known, b.known)
  assert.equal(allDocuments(a).length, 2)
  const fork = allDocuments(b).find(item => item.conflictOf === doc.id)
  a = await exchange(staged(a, { ...fork, title: '三稿' }), send)
  b = await exchange(staged(b, { ...fork, title: '四稿' }), receive)
  a = await exchange(a, send)
  assert.deepEqual(a.known, b.known)
  assert.equal(allDocuments(a).length, 3)
  const records = await readdir(path)
  assert.equal(records.length, 5)
  const filename = join(path, Object.values(a.known)[0].tip + '.json')
  await rename(filename, filename + '.waiting')
  await assert.rejects(exchange(a, send), /下载完整/)
  const partial = await exchange(createReplica(), receive)
  assert.ok(allDocuments(partial).length < 3)
  await rename(filename + '.waiting', filename)
  assert.deepEqual((await exchange(b, receive)).known, a.known)
  assert.deepEqual((await exchange(partial, receive)).known, a.known)
})

test('two independent SQLite libraries sync through the configured folder and recover after disconnection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-pair-'))
  const folder = join(root, 'drive')
  await mkdir(folder)
  const clients = ['a', 'b'].map(name => {
    const db = openLocal(join(root, name + '.sqlite'), { examples: false })
    const sync = synchronizer(db, {}, () => {})
    const put = doc => db.commit({ ...db.state, replica: staged(db.state.replica, doc) })
    return { db, sync, put }
  })
  t.after(async () => {
    for (const { sync, db } of clients) { sync.close(); db.close() }
    await rm(root, { recursive: true, force: true })
  })
  const [a, b] = clients
  const doc = make('第一台')
  a.put(doc)
  await a.sync.configure({ mode: 'folder', folder })
  await a.sync.run()
  assert.equal(a.sync.status().error, '')
  await b.sync.configure({ mode: 'folder', folder })
  await b.sync.run()
  assert.deepEqual(titles(b.db.state.replica), ['第一台'])
  await rename(folder, folder + '-offline')
  a.put({ ...doc, title: '离线编辑' })
  await a.sync.run()
  assert.ok(a.sync.status().error)
  assert.equal(a.sync.status().pending, 1)
  a.put({ ...doc, title: '断线后的第二次编辑' })
  await rename(folder + '-offline', folder)
  await a.sync.run()
  await b.sync.run()
  assert.equal(a.sync.status().pending, 0)
  assert.deepEqual(titles(b.db.state.replica), ['断线后的第二次编辑'])
  await writeFile(join(folder, 'PromptNest.library', randomUUID() + '.json'), '{')
  await b.sync.run()
  assert.ok(b.sync.status().error)
  assert.deepEqual(titles(b.db.state.replica), ['断线后的第二次编辑'])
})
