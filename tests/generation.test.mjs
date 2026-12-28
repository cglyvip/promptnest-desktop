import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generation } from '../desktop/generation.mjs'

const video = { kind: 'video', protocol: 'json', base: 'https://video.test/v1', path: '/clips', model: 'video-test' }
const input = revision => ({ kind: 'video', revision, prompt: '杯子缓慢转动', seconds: 4 })
const pending = signal => new Promise((_, reject) => {
  signal.throwIfAborted()
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-generation-'))
  const file = join(root, 'generation.sqlite')
  // Only opaque handles cross the test vault boundary. Never write keys to a test log.
  const entries = new Map()
  const vault = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const handle = randomUUID()
      entries.set(handle, value)
      return Buffer.from(handle)
    },
    decryptString: bytes => entries.get(bytes.toString()),
  }
  const calls = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (url, { method, signal }) => {
    calls.push(method + ' ' + url)
    const reply = replies.shift()
    if (!reply) throw new Error('Unexpected test request')
    return typeof reply === 'function' ? reply(signal) : reply
  })
  const events = new EventEmitter()
  let ai
  function restart() {
    ai?.close()
    ai = generation(file, vault, id => events.emit('change', id), { interval: 1 })
    return ai
  }
  async function settled(id) {
    const signal = AbortSignal.timeout(5000)
    while (['sending', 'running'].includes(ai.detail(id).state)) {
      await once(events, 'change', { signal })
    }
    return ai.detail(id)
  }
  t.after(async () => {
    ai?.close()
    await rm(root, { recursive: true, force: true })
  })
  restart()
  const key = randomBytes(32).toString('hex')
  const { revision } = ai.save({ ...video, key }).video
  return { ai, key, file, revision, calls, replies, restart, settled }
}

test('A lost POST response remains uncertain after restart and cannot be resumed or replayed', async t => {
  const { ai, revision, key, calls, replies, restart, settled } = await setup(t)
  replies.push(() => { throw new TypeError('Connection lost') })
  const id = ai.submit(input(revision))
  const job = await settled(id)
  assert.equal(job.state, 'unknown')
  assert.match(job.error, /核对平台记录/)
  assert.ok(!JSON.stringify(job).includes(key))
  const reopened = restart()
  assert.deepEqual(reopened.detail(id), job)
  assert.throws(() => reopened.resume(id, revision), /没有可继续查询/)
  assert.deepEqual(calls, ['POST https://video.test/v1/clips'])
})

for (const action of ['stop', 'restart']) {
  test('A ' + action + ' during submission preserves one uncertain job and blocks concurrent changes', async t => {
    const { ai, revision, calls, replies, restart, settled } = await setup(t)
    replies.push(pending)
    const id = ai.submit(input(revision))
    assert.equal(ai.detail(id).state, 'sending')
    assert.throws(() => ai.submit(input(revision)), /正在处理/)
    assert.throws(() => ai.clear('video'), /正在处理/)
    assert.throws(() => ai.save(video), /正在处理/)
    assert.throws(() => ai.remove(id), /停止等待/)
    if (action === 'stop') {
      ai.stop(id)
      assert.equal((await settled(id)).state, 'unknown')
    }
    const reopened = restart()
    const job = reopened.detail(id)
    assert.equal(job.state, 'unknown')
    assert.match(job.error, /核对平台记录/)
    assert.equal(job.request.prompt, input(revision).prompt)
    assert.equal(reopened.history().length, 1)
    assert.throws(() => reopened.resume(id, revision), /没有可继续查询/)
    assert.deepEqual(calls, ['POST https://video.test/v1/clips'])
  })
}

test('An immediate provider failure keeps the video ID but discards raw error details', async t => {
  const { ai, revision, calls, replies, restart, settled } = await setup(t)
  const privateDetail = randomUUID()
  replies.push(Response.json({ id: 'shot_rejected', status: 'failed', error: { message: privateDetail } }))
  const id = ai.submit(input(revision))
  const job = await settled(id)
  assert.equal(job.state, 'failed')
  assert.equal(job.remote, 'shot_rejected')
  assert.ok(!JSON.stringify(job).includes(privateDetail))
  const reopened = restart()
  assert.deepEqual(reopened.detail(id), job)
  assert.throws(() => reopened.resume(id, revision), /没有可继续查询/)
  assert.deepEqual(calls, ['POST https://video.test/v1/clips'])
})

test('A saved video ID survives an interrupted poll, rejects changed targets and resumes only by GET', async t => {
  const { ai, key, revision, calls, replies, restart, settled } = await setup(t)
  const poll = Promise.withResolvers()
  replies.push(Response.json({ id: 'shot_1', status: 'queued' }), signal => {
    poll.resolve()
    return pending(signal)
  })
  const id = ai.submit(input(revision))
  await poll.promise
  const reopened = restart()
  assert.equal(reopened.detail(id).remote, 'shot_1')
  assert.equal(reopened.detail(id).state, 'paused')
  reopened.clear('video')
  assert.throws(() => reopened.resume(id, revision), /恢复/)
  for (const change of [{ base: 'https://new.test/v1' }, { path: '/other' }, { model: 'different' }, { protocol: 'videos' }]) {
    const changed = reopened.save({ ...video, key, ...change }).video
    assert.throws(() => reopened.resume(id, changed.revision), /恢复/)
  }
  const restored = reopened.save({ ...video, key }).video
  assert.throws(() => reopened.resume(id, revision), /恢复/)
  assert.throws(() => reopened.submit(input(revision)), /已变化/)
  assert.deepEqual(calls, ['POST https://video.test/v1/clips', 'GET https://video.test/v1/clips/shot_1'])

  replies.push(new Response(null, { status: 401 }), Response.json({ id: 'other', status: 'completed' }),
    Response.json({ id: 'shot_1', status: 'completed' }), new Response(null, { status: 503 }),
    Response.json({ id: 'shot_1', status: 'failed', error: { message: 'Provider declined' } }))
  for (const reason of [/401/, /编号不匹配/, /503/]) {
    reopened.resume(id, restored.revision)
    assert.throws(() => reopened.resume(id, restored.revision), /正在处理/)
    const job = await settled(id)
    assert.equal(job.state, 'paused')
    assert.match(job.error, reason)
    assert.equal(job.remote, 'shot_1')
  }
  reopened.resume(id, restored.revision)
  assert.equal((await settled(id)).state, 'failed')
  assert.throws(() => reopened.resume(id, restored.revision), /没有可继续查询/)
  const query = 'GET https://video.test/v1/clips/shot_1'
  assert.deepEqual(calls, ['POST https://video.test/v1/clips', query, query, query, query, query + '/content', query])
})

test('Local profiles, image bytes, history and deletion are independent across restarts', async t => {
  const { ai, key, file, calls, replies, restart, settled } = await setup(t)
  const imageKey = randomBytes(32).toString('hex')
  const profiles = ai.save({ kind: 'image', base: 'https://images.test/v1', protocol: 'images', model: 'image-test', key: imageKey })
  assert.equal(calls.length, 0)
  assert.ok(profiles.image.hasKey && profiles.video.hasKey)
  assert.ok(!Object.hasOwn(profiles.image, 'encrypted'))
  const png = await readFile(new URL('../src/mark.png', import.meta.url))
  replies.push(Response.json({ data: [{ b64_json: png.toString('base64') }] }))
  const id = ai.submit({ kind: 'image', revision: profiles.image.revision, prompt: '台灯', first: png })
  const job = await settled(id)
  assert.equal(job.state, 'done')
  assert.equal(job.request.first, true)
  assert.equal(job.length, png.length)
  const reopened = restart()
  const disk = await readFile(file)
  for (const value of [key, imageKey]) {
    assert.ok(!disk.includes(value))
    assert.ok(!JSON.stringify([reopened.configList(), reopened.history(), reopened.detail(id)]).includes(value))
  }
  assert.deepEqual(reopened.clear('image'), { video: profiles.video })
  assert.deepEqual(reopened.detail(id), job)
  assert.ok(png.equals(reopened.asset(id).bytes))
  reopened.remove(id)
  const final = restart()
  assert.throws(() => final.asset(id), /找不到/)
  assert.deepEqual(final.history(), [])
  assert.deepEqual(final.configList(), { video: profiles.video })
  assert.deepEqual(calls, ['POST https://images.test/v1/images/edits'])
})
