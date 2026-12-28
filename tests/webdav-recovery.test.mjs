import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openLocal } from '../desktop/storage.mjs'
import { synchronizer } from '../desktop/sync.mjs'
import { stageDocuments } from '../src/replica.mjs'
import { makeShot, toLibrary } from '../src/shot.mjs'
import { davServer } from './dav-server.mjs'

const vault = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() }

async function setup(t, persistent = false) {
  const server = await davServer()
  const dir = persistent && await mkdtemp(join(tmpdir(), 'promptnest-dav-'))
  const filename = dir ? join(dir, 'library.sqlite') : ':memory:'
  const { url, username, password } = server
  const config = { mode: 'webdav', url, username, password }
  const attempts = []
  const faults = {}
  const bodyFaults = {}
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const { method } = options
    attempts.push(target === url ? 'parent' : method)
    const code = faults[method]?.shift()
    if (code) throw new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code, syscall: 'connect' }) })
    const response = await server.fetch(target, options)
    const failure = bodyFaults[method]?.shift()
    if (!failure) return response
    await response.body.cancel()
    return new Response(new ReadableStream({
      pull(controller) { controller.error(failure) },
    }), { status: response.status })
  })
  const events = new EventEmitter()
  let db, sync
  function restart() {
    sync?.close()
    db?.close()
    db = openLocal(filename, { examples: false })
    sync = synchronizer(db, vault, () => {
      if (!sync.status().busy) events.emit('idle')
    })
    return sync
  }
  t.after(async () => {
    sync?.close()
    db?.close()
    await server.close()
    if (dir) await rm(dir, { recursive: true, force: true })
  })
  const doc = toLibrary(makeShot())
  const edit = () => db.commit({ ...db.state, replica: stageDocuments(db.state.replica, [doc]) })
  return { config, sync: restart(), restart, events, server, faults, bodyFaults, attempts, edit, doc }
}

test('WebDAV retries a transient directory probe and read-back without duplicating the upload', async t => {
  const { sync, config, server, faults, attempts, edit } = await setup(t)
  faults.PROPFIND = ['EAI_AGAIN']
  faults.GET = ['UND_ERR_CONNECT_TIMEOUT']
  await sync.configure(config)
  assert.deepEqual(attempts, ['parent', 'parent'])
  edit()
  await sync.run()
  assert.equal(sync.status().error, '')
  assert.equal(sync.status().pending, 0)
  assert.deepEqual(attempts.slice(-3), ['PUT', 'GET', 'GET'])
  assert.equal(server.calls.filter(method => method === 'PUT').length, 1)
})

const interruptedBody = () => new TypeError('terminated', {
  cause: Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' }),
})

test('WebDAV retries interrupted response bodies without repeating an accepted PUT', async t => {
  const { sync, config, bodyFaults, attempts, edit, server } = await setup(t)
  bodyFaults.PROPFIND = [interruptedBody()]
  await sync.configure(config)
  assert.deepEqual(attempts, ['parent', 'parent'])
  bodyFaults.GET = [interruptedBody(), interruptedBody()]
  edit()
  await sync.run()
  assert.match(sync.status().error, /连接中断/)
  assert.equal(sync.status().pending, 1)
  assert.deepEqual(attempts.slice(-3), ['PUT', 'GET', 'GET'])
  await sync.run()
  assert.equal(sync.status().error, '')
  assert.equal(sync.status().pending, 0)
  assert.equal(server.calls.filter(method => method === 'PUT').length, 1)
})

test('An interrupted or timed-out directory body allows offline save and keeps automatic verification active', async t => {
  const { sync, config, bodyFaults, server, attempts, edit } = await setup(t)
  bodyFaults.PROPFIND = [new DOMException('The operation timed out', 'TimeoutError')]
  await assert.rejects(sync.testWebdav(config), { unavailable: true, message: /响应超时/ })
  assert.deepEqual(attempts, ['parent'])
  bodyFaults.PROPFIND = [interruptedBody(), interruptedBody()]
  await assert.rejects(sync.configure(config), { unavailable: true, message: /连接中断/ })
  assert.equal(sync.status().mode, 'local')
  await sync.configure({ ...config, offline: true })
  edit()
  bodyFaults.PROPFIND = [interruptedBody(), interruptedBody()]
  await sync.run()
  assert.match(sync.status().error, /连接中断/)
  assert.equal(sync.status().unverified, true)
  assert.equal(sync.status().paused, false)
  assert.equal(sync.status().pending, 1)
  assert.equal(server.created, false)
  assert.deepEqual(attempts, Array(5).fill('parent'))
  await sync.run()
  assert.equal(sync.status().error, '')
  assert.equal(sync.status().unverified, false)
  assert.equal(sync.status().pending, 0)
  assert.equal(server.files.size, 1)
})

test('Offline verification runs on schedule, pauses on 401 and resumes on explicit retry', async t => {
  const { sync, config, server, attempts, edit, events } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  server.failed = 503
  await sync.configure({ ...config, offline: true })
  edit()
  async function advance(ms) {
    t.mock.timers.tick(ms)
    if (sync.status().busy) await once(events, 'idle', { signal: AbortSignal.timeout(5000) })
    assert.equal(sync.status().busy, false)
  }
  await advance(59999)
  assert.deepEqual(attempts, [])
  await advance(1)
  assert.deepEqual(attempts, ['parent'])
  assert.match(sync.status().error, /503/)
  assert.equal(sync.status().paused, false)
  server.failed = 401
  await advance(60000)
  assert.deepEqual(attempts, ['parent', 'parent'])
  assert.match(sync.status().error, /401/)
  assert.equal(sync.status().paused, true)
  server.failed = 0
  sync.schedule()
  await advance(120000)
  assert.deepEqual(attempts, ['parent', 'parent'])
  assert.equal(sync.status().pending, 1)
  assert.equal(server.created, false)
  await sync.run()
  assert.equal(sync.status().paused, false)
  assert.equal(sync.status().unverified, false)
  assert.equal(sync.status().pending, 0)
  assert.equal(server.files.size, 1)
})

test('WebDAV limits persistent timeouts to two attempts and identifies loopback separately', async t => {
  const { sync, config, faults, attempts } = await setup(t)
  faults.PROPFIND = Array(6).fill('ETIMEDOUT')
  await assert.rejects(sync.configure(config), /超时/)
  assert.deepEqual(attempts, ['parent', 'parent'])
  await assert.rejects(sync.testWebdav({ ...config, url: 'http://127.0.0.1:39721/' }), /本机|回环/)
  assert.equal(attempts.length, 4)
  assert.equal(sync.status().mode, 'local')
})

test('WebDAV preserves unverified settings and pending edits across restart until the parent is readable', async t => {
  const { sync, config, server, faults, attempts, edit, restart, doc } = await setup(t, true)
  edit()
  faults.PROPFIND = Array(6).fill('ETIMEDOUT')
  await sync.configure({ ...config, offline: true })
  assert.equal(sync.status().unverified, true)
  await sync.run()
  assert.match(sync.status().error, /超时/)
  assert.equal(sync.status().pending, 1)
  assert.ok(attempts.every(step => step === 'parent'))

  const resumed = restart()
  assert.equal(resumed.status().unverified, true)
  assert.equal(resumed.status().pending, 1)
  assert.ok(!JSON.stringify(resumed.status()).includes(config.password))
  faults.PROPFIND = []
  server.failed = 401
  attempts.length = 0
  await resumed.run()
  assert.match(resumed.status().error, /401/)
  assert.equal(resumed.status().paused, true)
  assert.equal(resumed.status().unverified, true)
  assert.equal(resumed.status().pending, 1)
  assert.deepEqual(attempts, ['parent'])
  assert.equal(server.created, false)

  server.failed = 0
  attempts.length = 0
  await resumed.run()
  assert.deepEqual(attempts, ['parent', 'PROPFIND', 'MKCOL', 'PROPFIND', 'PUT', 'GET'])
  assert.equal(resumed.status().error, '')
  assert.equal(resumed.status().pending, 0)
  assert.ok(!resumed.status().unverified)
  assert.deepEqual(JSON.parse([...server.files.values()][0]).doc, doc)
  assert.ok(!restart().status().unverified)
})

test('An unverified change of account can be abandoned without detaching or replaying the original library', async t => {
  const { sync, config, server, edit, restart } = await setup(t, true)
  await sync.configure(config)
  edit()
  await sync.run()
  const previous = sync.status().lastSyncAt
  assert.ok(previous)
  await sync.configure({ ...config, username: 'other', offline: true })
  await sync.run()
  assert.equal(sync.status().paused, true)
  assert.equal(sync.status().lastSyncAt, null)
  assert.equal(sync.status().pending, 0)
  const restored = restart()
  await restored.configure({ mode: 'local' })
  await restored.configure(config)
  assert.equal(restored.status().lastSyncAt, previous)
  assert.equal(restored.status().pending, 0)
  await restored.run()
  assert.equal(restored.status().error, '')
  assert.equal(server.calls.filter(method => method === 'PUT').length, 1)
})

test('WebDAV never immediately retries HTTP responses, certificate errors or writes', async t => {
  const { sync, config, server, faults, attempts, edit } = await setup(t)
  for (const status of [401, 429, 503]) {
    server.failed = status
    await assert.rejects(sync.testWebdav(config), new RegExp(String(status)))
    assert.deepEqual(attempts.splice(0), ['parent'])
  }
  server.failed = 0
  faults.PROPFIND = ['CERT_HAS_EXPIRED']
  await assert.rejects(sync.testWebdav(config), /证书/)
  assert.deepEqual(attempts.splice(0), ['parent'])
  await sync.configure(config)
  edit()
  for (const method of ['MKCOL', 'PUT']) {
    faults[method] = ['ETIMEDOUT']
    await sync.run()
    assert.ok(sync.status().error)
    assert.equal(sync.status().pending, 1)
    assert.equal(attempts.filter(step => step === method).length, 1)
    assert.equal(server.files.size, 0)
  }
  await sync.run()
  assert.equal(sync.status().error, '')
  assert.equal(sync.status().pending, 0)
  assert.equal(server.files.size, 1)
})
