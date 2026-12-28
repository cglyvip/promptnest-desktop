import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { client, describe, ModelError, prepare, profile } from '../desktop/inference.mjs'
import { providers } from '../src/providers.mjs'

const base = 'https://models.test/v1'
const png = await readFile(new URL('../src/mark.png', import.meta.url))
const vault = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(text),
  decryptString: bytes => bytes.toString(),
}
const prompt = '灯光逐渐亮起'
function settings(protocol, extras = {}) {
  return { kind: providers[protocol].kind, protocol, base, model: 'demo', key: randomBytes(24).toString('hex'), ...extras }
}

// No external transport. Keep credentials out of assertion diffs and errors.
function fixture(t, protocol, extras = {}) {
  const input = settings(protocol, extras)
  const config = profile(input, null, vault)
  const replies = []
  const calls = []
  const assets = []
  const ids = []
  function reply() {
    assert.ok(replies.length, 'Unexpected request')
    const next = replies.shift()
    return next instanceof Response ? next : Response.json(next)
  }
  t.mock.method(globalThis, 'fetch', async (url, { headers, method, body, redirect }) => {
    assert.equal(redirect, 'manual')
    assert.ok(headers.Authorization === 'Bearer ' + input.key, 'Wrong model credentials')
    calls.push({ url, method, body })
    return reply()
  })
  const api = client(config, vault, new AbortController().signal, async (url, signal) => {
    assert.ok(signal instanceof AbortSignal)
    assets.push(url.href)
    return reply()
  })
  const run = (fields = {}, remote) => api.run(prepare(config, { prompt, ...fields }), fields, remote, id => ids.push(id))
  return { calls, replies, api, assets, ids, run, key: input.key }
}

test('Model settings reuse credentials only for the same base and allow anonymous loopback', () => {
  const input = settings('responses')
  const saved = profile(input, null, vault)
  const again = changes => profile({ ...input, key: '', ...changes }, saved, vault)
  assert.ok(again({ base: base + '/' }).encrypted === saved.encrypted)
  assert.throws(() => again({ base: base + '/other' }), /密钥/)
  assert.throws(() => again({ anonymous: true }), /本机/)
  assert.ok(!again({ base: 'http://127.0.0.1:8123/v1', anonymous: true }).encrypted)
  for (const base of ['http://models.test', 'https://models.test/v1?x=1', 'https://models.test/v1/responses']) {
    assert.throws(() => again({ base }), /基础地址/)
  }
  assert.throws(() => again({ model: 'bad id' }), /模型 ID/)
  assert.throws(() => again({ kind: 'image' }), /协议/)
  assert.throws(() => profile(settings('json', { path: 'create' }), null, vault), /相对路径/)
})

test('Model lists use a single read and exclude unsupported IDs and reflected credentials', async t => {
  const { api, calls, replies, key } = fixture(t, 'responses')
  replies.push({ data: ['demo', '', 'bad id', 'x'.repeat(161), key, null, 'demo-v2'].map(id => ({ id })) })
  const ids = await api.models()
  assert.ok(!ids.some(id => id.includes(key)))
  assert.deepEqual(ids, ['demo', 'demo-v2'])
  assert.deepEqual(calls, [{ method: 'GET', url: base + '/models', body: undefined }])
  replies.push({ data: null })
  await assert.rejects(api.models(), /模型列表/)
})

test('Generation input limits are enforced before sending frames or messages', () => {
  const video = settings('videos')
  const dual = settings('json')
  const chat = settings('chat')
  assert.throws(() => prepare(chat, { messages: Array(33).fill({ role: 'user', content: prompt }) }), /消息/)
  assert.throws(() => prepare(chat, { prompt: 'a'.repeat(120001) }), /12 万字/)
  assert.throws(() => prepare(chat, { prompt, first: png }), /PNG/)
  assert.throws(() => prepare(video, { prompt, size: '720x8193' }), /尺寸/)
  assert.throws(() => prepare(video, { prompt, first: png, last: png }), /尾帧/)
  assert.throws(() => prepare(dual, { prompt, last: png }), /首帧/)
  assert.throws(() => prepare(dual, { prompt, ratio: '5:1' }), /画幅/)
  assert.equal(prepare(video, { prompt, seconds: '' }).seconds, 0)
  assert.equal(prepare(video, { prompt, seconds: '120' }).seconds, 120)
  for (const seconds of ['1.5', '121', '-1', '0']) assert.throws(() => prepare(video, { prompt, seconds }), /秒/)
})

test('Responses preserves roles, disables storage and combines output text in order', async t => {
  const { calls, replies, run } = fixture(t, 'responses')
  const messages = [{ role: 'system', content: '描述光线' }, { role: 'user', content: prompt }]
  replies.push({ status: 'completed', output: [
    { type: 'reasoning' },
    { content: [{ type: 'output_text', text: '起始' }] },
    { content: [{ type: 'output_text', text: '结束' }] },
  ] }, { output_text: '完成' })
  assert.deepEqual(await run({ messages }), { text: '起始\n结束' })
  assert.equal(calls[0].url, base + '/responses')
  assert.equal(calls[0].method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].body), { model: 'demo', input: messages, store: false })
  assert.deepEqual(await run(), { text: '完成' })
  assert.deepEqual(JSON.parse(calls[1].body).input, [{ role: 'user', content: prompt }])
})

test('Partial or cancelled Responses text is never a successful output', async t => {
  const { replies, run } = fixture(t, 'responses')
  for (const status of ['incomplete', 'failed', 'cancelled', 'in_progress']) {
    replies.push({ status, output_text: '未完成的结果' })
    await assert.rejects(run(), ModelError)
  }
})

test('Custom JSON sends both PNGs and polls the same task at the configured path', async t => {
  const path = '/render/v2/create'
  const { calls, replies, run, assets, ids } = fixture(t, 'json', { path })
  const id = 'clip:12'
  const url = 'https://media.test/clip.mp4'
  replies.push({ data: { task_id: id, status: 'queued', progress: 0 } },
    { data: { task_id: id, status: 'success', video_url: url } }, new Response(null, { status: 410 }))
  // Distinct frames expose accidental swaps or duplicate serialization.
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const fields = { seconds: '4', ratio: '9:16', first: png, last: pixel }
  assert.deepEqual(await run(fields), { pending: true, progress: 0 })
  assert.deepEqual(ids, [id])
  const uri = frame => 'data:image/png;base64,' + frame.toString('base64')
  assert.deepEqual(JSON.parse(calls[0].body), {
    model: 'demo', prompt, duration: 4, ratio: '9:16', image: uri(png), last_frame: uri(pixel),
  })
  await assert.rejects(run({}, id), /下载失败.*410/)
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [
    ['POST', base + path], ['GET', base + path + '/clip%3A12'],
  ])
  assert.equal(calls[1].body, undefined)
  assert.deepEqual(assets, [url])
  assert.deepEqual(ids, [id])
})

test('Polling never downloads another task or replaces the original ID on an API error', async t => {
  const { calls, replies, run, assets, ids } = fixture(t, 'ark')
  replies.push({ id: 'task_2', status: 'succeeded', content: { video_url: 'https://media.test/other.mp4' } },
    { error: { message: 'temporarily unavailable' } })
  await assert.rejects(run({}, 'task_1'), /任务编号不匹配/)
  await assert.rejects(run({}, 'task_1'), { terminal: false })
  assert.deepEqual(assets, [])
  assert.deepEqual(ids, [])
  assert.deepEqual(calls, Array(2).fill({ method: 'GET', url: base + '/contents/generations/tasks/task_1', body: undefined }))
})

test('A failed video task carrying an error object keeps its ID and reports a terminal failure', async t => {
  const { replies, run, ids } = fixture(t, 'videos')
  const failure = { id: 'task_1', status: 'failed', error: { message: 'rejected' } }
  replies.push(failure, failure)
  await assert.rejects(run(), { terminal: true, message: /视频任务失败/ })
  await assert.rejects(run({}, failure.id), { terminal: true, message: /视频任务失败/ })
  assert.deepEqual(ids, [failure.id])
})

test('Video content redirects resolve against the task URL even on immediate completion', async t => {
  const { calls, replies, assets, run } = fixture(t, 'videos')
  replies.push({ id: 'task_1', status: 'completed' },
    new Response(null, { status: 302, headers: { Location: 'clip.mp4' } }), new Response(null, { status: 410 }))
  await assert.rejects(run(), /410/)
  assert.equal(calls[1].url, base + '/videos/task_1/content')
  assert.deepEqual(assets, [base + '/videos/task_1/clip.mp4'])
})

test('Image result downloads preserve bytes, follow HTTPS redirects and reject invalid responses', async t => {
  const { calls, replies, run, assets } = fixture(t, 'images')
  const link = { data: [{ url: 'https://media.test/download/start' }] }
  replies.push(link, new Response(null, { status: 302, headers: { Location: '../image.png' } }), new Response(png))
  assert.deepEqual(await run(), { ext: 'png', bytes: png })
  assert.deepEqual(assets, ['https://media.test/download/start', 'https://media.test/image.png'])
  assert.equal(calls.length, 1)
  replies.push(link, new Response(null, { status: 302, headers: { Location: 'http://media.test/image.png' } }))
  await assert.rejects(run(), /HTTPS/)
  replies.push(link, new Response('Not an image'))
  await assert.rejects(run(), /PNG/)
  replies.push(link, new Response('too large', { headers: { 'Content-Length': 32 * 1024 * 1024 + 1 } }))
  await assert.rejects(run(), /32 MB/)
})

test('Model errors keep server bodies private and never retry a generation request', async t => {
  const { replies, calls, run, key } = fixture(t, 'chat')
  replies.push(new Response(key, { status: 429 }), new Response('invalid JSON'), { choices: [{ message: { content: key } }] })
  await assert.rejects(run(), error => describe(error).includes('429') && !describe(error).includes(key))
  await assert.rejects(run(), /有效 JSON/)
  await assert.rejects(run(), ModelError)
  assert.deepEqual(calls.map(call => call.method), ['POST', 'POST', 'POST'])
})
