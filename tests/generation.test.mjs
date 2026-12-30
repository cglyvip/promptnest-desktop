import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { flash } from '../src/agnes.mjs'
import { generation } from '../desktop/generation.mjs'

const video = { kind: 'video', protocol: 'json', base: 'https://video.test/v1', path: '/clips', model: 'video-test' }
const input = revision => ({ kind: 'video', revision, prompt: '杯子缓慢转动', seconds: 4 })
const pending = signal => new Promise((_, reject) => {
  signal.throwIfAborted()
  signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})

async function setup(t, options = {}) {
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
  const bodies = []
  const calls = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (url, { method, signal, body }) => {
    if (typeof body === 'string') bodies.push(JSON.parse(body))
    calls.push(method + ' ' + url)
    const reply = replies.shift()
    if (!reply) throw new Error('Unexpected test request')
    return typeof reply === 'function' ? reply(signal) : reply
  })
  const events = new EventEmitter()
  let ai
  function restart() {
    ai?.close()
    ai = generation(file, vault, id => events.emit('change', id), { interval: 1, ...options })
    return ai
  }
  async function settled(id) {
    const signal = AbortSignal.timeout(5000)
    while (['uploading', 'sending', 'running'].includes(ai.detail(id).state)) {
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
  return { ai, key, file, revision, calls, bodies, replies, restart, settled, events }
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

const agnes = { kind: 'video', protocol: 'agnes', base: flash.base, model: flash.model }
test('Agnes relay mixed references retain order without leaking URLs, upload bytes or retrying on resume', async t => {
  const picture = await readFile(new URL('../src/mark.png', import.meta.url))
  const wav = Buffer.alloc(80)
  wav.write('RIFF')
  wav.write('WAVE', 8)
  let uploads = 0
  const relay = { async publish(files, rev) {
    assert.equal(rev, 'approved')
    assert.deepEqual(files.map(v => v.ext), ['png', 'wav'])
    uploads++
    return ['https://media.test/a.png', 'https://media.test/b.wav']
  } }
  const { ai, file, calls, replies, key, bodies, restart, settled } = await setup(t, { relay })
  const { revision } = ai.save({ ...agnes, key }).video
  const fields = { ...input(revision), mode: 'reference', images: ['https://media.test/image?signature=sample', picture], audios: [wav] }
  assert.throws(() => ai.submit(fields), /中转/)
  assert.equal(uploads, 0)
  replies.push(Response.json({ video_id: 'video_b', task_id: 'task_a', status: 'queued' }), new Response(null, { status: 503 }))
  const id = ai.submit({ ...fields, relayRevision: 'approved' })
  assert.equal((await settled(id)).state, 'paused')
  assert.deepEqual(bodies[0].images, [fields.images[0], 'https://media.test/a.png'])
  assert.deepEqual(bodies[0].audios, ['https://media.test/b.wav'])
  const app = restart()
  assert.equal(app.detail(id).taskId, 'task_a')
  const disk = await readFile(file)
  assert.ok(!disk.includes('media.test') && !disk.includes(picture))
  replies.push(Response.json({ id: 'wrong_task', status: 'completed' }), Response.json({ id: 'task_a', status: 'failed' }))
  app.resume(id, revision)
  assert.match((await settled(id)).error, /不匹配/)
  app.resume(id, revision)
  assert.equal((await settled(id)).state, 'failed')
  assert.equal(uploads, 1)
  const get = 'GET https://apihub.agnes-ai.com/agnesapi?video_id=video_b&model_name=agnes-video-2.5-flash'
  assert.deepEqual(calls, ['POST ' + flash.base + '/videos', get, get, get])
})

for (const op of ['error', 'stop', 'restart']) test('Agnes relay ' + op + ' before POST never submits a job', async t => {
  const relay = { async publish(files, rev, signal) {
    if (op === 'error') throw new Error('private connection info')
    return pending(signal)
  } }
  const { ai, calls, key, restart, settled } = await setup(t, { relay })
  const { revision } = ai.save({ ...agnes, key }).video
  const first = await readFile(new URL('../src/mark.png', import.meta.url))
  const id = ai.submit({ ...input(revision), mode: 'keyframe', first, relayRevision: 'approved' })
  if (op === 'restart') restart()
  if (op === 'stop') ai.stop(id)
  const job = await settled(id)
  assert.equal(job.state, 'failed')
  assert.match(job.error, /未提交/)
  assert.doesNotMatch(job.error, /private/)
  assert.deepEqual(calls, [])
})

test('Visual text jobs send their original user-turn images without persisting image bytes across restart', async t => {
  const { ai, key, file, replies, bodies, restart, settled } = await setup(t)
  const picture = await readFile(new URL('../src/mark.png', import.meta.url))
  const { text: config } = ai.save({ kind: 'text', protocol: 'chat', base: 'https://text.test/v1', model: 'vision-test', key })
  replies.push(Response.json({ choices: [{ message: { content: '图片中的文字已识别。' }, finish_reason: 'stop' }] }))
  const messages = [{ role: 'system', content: '请准确识别。' }, { role: 'user', content: '分析这张图片。' },
    { role: 'assistant', content: '这是一张参考图。' }, { role: 'user', content: '请提取图中文字。' }]
  const id = ai.submit({ kind: 'text', revision: config.revision, messages,
    attachments: [{ name: '参考图.png', bytes: picture, messageIndex: 1 }], maxTokens: 1024 })
  const job = await settled(id)
  assert.equal(job.state, 'done')
  assert.equal(job.text, '图片中的文字已识别。')
  assert.equal(bodies[0].messages[1].content[1].image_url.url, 'data:image/png;base64,' + picture.toString('base64'))
  assert.equal(bodies[0].messages[3].content, messages[3].content)
  assert.equal(job.request.attachments[0].messageIndex, 1)
  assert.equal(job.request.attachments[0].name, '参考图.png')
  assert.ok(!JSON.stringify(job).includes('data:image') && !JSON.stringify(job).includes(key))
  const reopened = restart()
  assert.deepEqual(reopened.detail(id), job)
  const disk = await readFile(file)
  assert.ok(!disk.includes(picture) && !disk.includes(picture.toString('base64')))
})

test('Named model changes invalidate old confirmations and cannot mutate an active generation', async t => {
  const { ai, key, replies, settled } = await setup(t)
  const text = { kind: 'text', protocol: 'chat', base: 'https://text.test/v1', model: 'plain-test', key }
  const first = ai.savePreset({ ...text, presetName: '日常文字' }).text
  const second = ai.savePreset({ ...text, model: 'vision-test', presetName: '图片理解' }).text
  assert.throws(() => ai.submit({ kind: 'text', revision: first.revision, prompt: '请求' }), /配置已变化/)
  const current = ai.usePreset(first.presetId).text
  assert.notEqual(current.revision, first.revision)
  replies.push(pending)
  const id = ai.submit({ kind: 'text', revision: current.revision, prompt: '正在生成的请求' })
  assert.throws(() => ai.usePreset(second.presetId), /正在处理/)
  assert.throws(() => ai.savePreset({ ...text, presetName: '其他' }), /正在处理/)
  assert.throws(() => ai.removePreset(first.presetId), /正在处理/)
  ai.stop(id)
  await settled(id)
  assert.equal(ai.usePreset(second.presetId).text.model, 'vision-test')
  assert.ok(!JSON.stringify(ai.presets()).includes(key) && !JSON.stringify(ai.configList()).includes('encrypted'))
})

const chatDelta = text => 'data: ' + JSON.stringify({ choices: [{ delta: text == null ? {} : { content: text } }] }) + '\n\n'
const chatStop = 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'

// A readable stream controlled by the test. The first pieces are delivered
// immediately; `release()` pushes the rest, and aborting rejects the read with
// the same AbortError a real fetch body produces.
function controlledStream(t, initial, rest = [], { keepOpen = false } = {}) {
  const encoder = new TextEncoder()
  let controller
  let onAbort
  const body = new ReadableStream({
    start(value) { controller = value; for (const piece of initial) value.enqueue(encoder.encode(piece)) },
    cancel() { onAbort?.() },
  }, { highWaterMark: 16 })
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    release() {
      for (const piece of rest) controller.enqueue(encoder.encode(piece))
      if (!keepOpen) controller.close()
    },
    abort() { onAbort?.() },
    bind(signal) {
      onAbort = () => {
        try { controller.error(signal.reason ?? new DOMException('Aborted', 'AbortError')) } catch {}
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    },
  }
}

async function textSetup(t) {
  const result = await setup(t)
  const { text: config } = result.ai.save({ kind: 'text', protocol: 'chat', base: 'https://text.test/v1', model: 'stream-test', key: result.key })
  return { ...result, config }
}

test('A streamed text job only becomes done after a complete response and saves the joined text', async t => {
  const { ai, config, replies, bodies, settled, restart } = await textSetup(t)
  replies.push(new Response(chatDelta('你好') + chatDelta('，世界') + chatStop, { headers: { 'Content-Type': 'text/event-stream' } }))
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '问候', stream: true })
  const job = await settled(id)
  assert.equal(job.state, 'done')
  assert.equal(job.text, '你好，世界')
  assert.equal(job.request.stream, true)
  assert.equal(bodies[0].stream, true)
  assert.deepEqual(restart().detail(id), job)
})

test('A stream cut off before completion is uncertain, keeps partial text and never retries', async t => {
  const { ai, config, replies, calls, settled, restart, events } = await textSetup(t)
  const source = controlledStream(t, [chatDelta('第一段'), chatDelta('第二段')])
  replies.push(source.response)
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '长文', stream: true })
  while (ai.detail(id).text !== '第一段第二段') await once(events, 'change')
  source.release()
  const job = await settled(id)
  assert.equal(job.state, 'unknown')
  assert.equal(job.text, '第一段第二段')
  assert.match(job.error, /保存/)
  assert.equal(restart().detail(id).text, '第一段第二段')
  assert.equal(restart().detail(id).state, 'unknown')
  assert.equal(calls.length, 1)
  assert.throws(() => restart().resume(id, config.revision), /没有可继续查询/)
})

test('Stopping a stream keeps received partial text and marks the job uncertain', async t => {
  const { ai, config, replies, settled, events, restart } = await textSetup(t)
  const source = controlledStream(t, [chatDelta('已收到'), chatDelta('的片段'), chatDelta('继续中')], [], { keepOpen: true })
  replies.push((signal) => { source.bind(signal); return source.response })
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '长文', stream: true })
  while (!(ai.detail(id).text || '').includes('继续中')) await once(events, 'change')
  ai.stop(id)
  const job = await settled(id)
  assert.equal(job.state, 'unknown')
  assert.equal(job.text, '已收到的片段继续中')
  assert.match(job.error, /停止本机等待/)
  assert.equal(restart().detail(id).state, 'unknown')
  assert.equal(restart().detail(id).text, '已收到的片段继续中')
})

test('Closing the app during a stream persists the received text and reopening never resumes it', async t => {
  const { ai, config, replies, events, file } = await textSetup(t)
  const source = controlledStream(t, [chatDelta('关闭前已收到')], [], { keepOpen: true })
  replies.push((signal) => { source.bind(signal); return source.response })
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '长文', stream: true })
  while (ai.detail(id).text !== '关闭前已收到') await once(events, 'change')
  ai.close()
  const reopened = generation(file, {
    isEncryptionAvailable: () => true, encryptString: () => Buffer.from('x'), decryptString: () => { throw new Error('unused') },
  }, () => {})
  const job = reopened.detail(id)
  assert.equal(job.state, 'unknown')
  assert.equal(job.text, '关闭前已收到')
  assert.match(job.error, /部分文字/)
  reopened.close()
})

const genReplySchema = {
  type: 'object',
  properties: { title: { type: 'string' }, score: { type: ['integer', 'null'] } },
  required: ['title', 'score'],
  additionalProperties: false,
}

test('A structured text job records the schema, stores only a reply that fits it, and stays done after restart', async t => {
  const { ai, config, replies, bodies, settled, restart } = await textSetup(t)
  const text = '{"title":"标题","score":7}'
  replies.push(Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }))
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '输出 JSON', schema: genReplySchema })
  const job = await settled(id)
  assert.equal(job.state, 'done')
  assert.equal(job.text, text)
  assert.equal(job.structured, true)
  assert.deepEqual(job.request.schema, genReplySchema)
  assert.deepEqual(bodies[0].response_format.json_schema.schema, genReplySchema)
  assert.equal(bodies[0].response_format.json_schema.strict, true)
  assert.equal(restart().detail(id).text, text)
})

test('A structured reply with the wrong shape is a terminal failure, keeps no text, and is never retried', async t => {
  const { ai, config, replies, calls, settled, restart } = await textSetup(t)
  replies.push(Response.json({ choices: [{ message: { content: '{"title":"缺分数"}' }, finish_reason: 'stop' }] }))
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '输出 JSON', schema: genReplySchema })
  const job = await settled(id)
  assert.equal(job.state, 'failed')
  assert.match(job.error, /不符合 JSON Schema/)
  assert.equal(job.text, null)
  assert.equal(calls.length, 1)
  assert.equal(restart().detail(id).state, 'failed')
})

test('A streamed structured job completes only on a fitting reply; a bad one fails and keeps what arrived', async t => {
  const { ai, config, replies, events, settled } = await textSetup(t)
  const good = '{"title":"分块","score":1}'
  const pieces = [good.slice(0, 10), good.slice(10)]
  replies.push(new Response(pieces.map(text => chatDelta(text)).join('') + chatStop, { headers: { 'Content-Type': 'text/event-stream' } }))
  const id = ai.submit({ kind: 'text', revision: config.revision, prompt: '输出 JSON', schema: genReplySchema, stream: true })
  const job = await settled(id)
  assert.equal(job.state, 'done')
  assert.equal(job.text, good)
  assert.equal(job.structured, true)
  replies.push(new Response(chatDelta('{"title":"坏"}') + chatStop, { headers: { 'Content-Type': 'text/event-stream' } }))
  const second = ai.submit({ kind: 'text', revision: config.revision, prompt: '输出 JSON', schema: genReplySchema, stream: true })
  const failed = await settled(second)
  assert.equal(failed.state, 'failed')
  assert.match(failed.error, /不符合 JSON Schema/)
  assert.equal(failed.text, '{"title":"坏"}')
})
