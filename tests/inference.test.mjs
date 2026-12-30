import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { build, client, describe, ModelError, prepare, profile } from '../desktop/inference.mjs'
import { flash } from '../src/agnes.mjs'
import { endpoint, providers } from '../src/providers.mjs'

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
    const authorized = protocol === 'anthropic' ? headers['x-api-key'] === input.key
      : protocol === 'gemini' ? headers['x-goog-api-key'] === input.key
      : headers.Authorization === 'Bearer ' + input.key
    assert.ok(authorized, 'Wrong model credentials')
    calls.push({ url, method, body })
    return reply()
  })
  const api = client(config, vault, new AbortController().signal, async (url, signal) => {
    assert.ok(signal instanceof AbortSignal)
    assets.push(url.href)
    return reply()
  })
  const run = (fields = {}, remote) => api.run(prepare(config, { prompt, ...fields }), fields, remote, id => ids.push(id))
  return { calls, replies, api, assets, ids, run, config, key: input.key }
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

const official = { base: flash.base, model: flash.model }
const first = 'https://media.test/first.png?sig=fixture'
const last = 'https://media.test/last.png'
const audio = 'https://media.test/audio.wav'
test('Agnes Flash uses the official POST, polls video_id and accepts a task id in completed status', async t => {
  const { calls, replies, run, assets, ids } = fixture(t, 'agnes', official)
  const id = 'video:123'
  const video = Buffer.alloc(32)
  video.write('ftyp', 4, 'ascii')
  replies.push({ video_id: id, id: 'task_a', task_id: 'task_a', status: 'queued', progress: 12 },
    { id: 'task_a', status: 'in_progress', progress: 67, internal_progress: 0, internal_status: 'pending' },
    { id: 'task_a', status: 'completed', internal_status: 'pending', url: 'https://media.test/result.mp4' },
    new Response(video))
  assert.deepEqual(await run({ mode: 'keyframe', seconds: '6', ratio: '9:16', first, last, seed: '0' }), { pending: true, progress: 12 })
  assert.deepEqual(JSON.parse(calls[0].body), {
    model: 'agnes-video-2.5-flash', prompt, seconds: '6', mode: 'keyframe', size: '720P', aspect_ratio: '9:16', n: 1,
    first_frame: first, last_frame: last, seed: 0,
  })
  assert.deepEqual(await run({}, id), { pending: true, progress: 67 })
  assert.deepEqual(await run({}, id), { ext: 'mp4', bytes: video })
  const poll = ['GET', 'https://apihub.agnes-ai.com/agnesapi?video_id=video%3A123&model_name=agnes-video-2.5-flash']
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [
    ['POST', 'https://apihub.agnes-ai.com/v1/videos'], poll, poll,
  ])
  assert.deepEqual(assets, ['https://media.test/result.mp4'])
  assert.deepEqual(ids, [id])
})

test('Agnes Flash omits unused fields in text, first, last and mixed reference requests', async t => {
  const { calls, replies, run } = fixture(t, 'agnes', official)
  for (const [mode, input, media] of [
    ['text', {}, {}], ['keyframe', { first }, { first_frame: first }], ['keyframe', { last }, { last_frame: last }],
    ['reference', { images: [last, first] }, { images: [last, first] }],
    ['reference', { audios: [audio] }, { audios: [audio] }],
    ['reference', { audios: [audio], images: [first] }, { audios: [audio], images: [first] }],
  ]) {
    replies.push({ video_id: 'v' })
    await run({ mode, ...input })
    assert.deepEqual(JSON.parse(calls.at(-1).body), {
      model: flash.model, prompt, seconds: '5', size: '720P', n: 1, aspect_ratio: '16:9', mode, ...media,
    })
  }
})

test('Agnes Flash rejects invalid settings, private links, unsupported ratios, mixed modes and dangling tokens', () => {
  const config = profile(settings('agnes', official), null, vault)
  for (const change of [{ base }, { model: 'agnes-video-2.5' }, { protocol: 'videos' }]) {
    assert.throws(() => profile(settings('agnes', { ...official, ...change }), null, vault), /Agnes/)
  }
  const verify = input => prepare(config, { prompt, ...input })
  for (const seconds of [3, 13, '4.5', 0, '5e0']) assert.throws(() => verify({ seconds }), /时长/)
  for (const ratio of flash.ratios) for (const seconds of [4, 12]) assert.equal(verify({ ratio, seconds }).seconds, seconds)
  for (const url of ['http://cdn.test/a', 'https://127.0.0.1/a', 'https://localhost/a', 'https://10.0.0.2/a',
    'https://[::1]/', 'https://cdn.test/a#b', 'https://a@cdn.test/a', 'data:image/png;base64,invalid']) {
    assert.throws(() => verify({ mode: 'keyframe', first: url }), /HTTPS/)
  }
  for (const input of [{ ratio: '2:3' }, { size: '1080P' }, { mode: 'keyframe' }, { first }, { mode: 'reference' },
    { mode: 'keyframe', first, images: [last] }, { seed: '1.3' }, { seed: '9007199254740992' }, { videos: [first] },
    { mode: 'reference', images: Array(6).fill(first) }, { mode: 'reference', audios: Array(4).fill(audio) },
    { mode: 'reference', prompt: '<Picture 2>', images: [first] }, { mode: 'reference', audios: [png] }]) {
    assert.throws(() => verify(input), ModelError)
  }
  const spec = verify({ mode: 'reference', images: Array(5).fill(first), audios: Array(3).fill(audio), prompt: '<Picture 5> <Audio 3>' })
  assert.equal(spec.imageCount, 5)
  assert.ok(!JSON.stringify(spec).includes('media.test'))
})

test('Agnes Flash never polls a task id or falls back to content, and rejects mismatched video and failed results', async t => {
  const { replies, run, calls, ids, assets } = fixture(t, 'agnes', official)
  replies.push({ id: 'task_only', task_id: 'task_only' },
    { video_id: 'other', status: 'completed', url: first },
    { id: 'task_only', status: 'completed', video_url: first },
    { status: 'failed', error: { detail: first } },
    { status: 'completed', url: last }, new Response(null, { status: 410 }))
  await assert.rejects(run(), /video_id/)
  await assert.rejects(run({}, 'v'), /不匹配/)
  await assert.rejects(run({}, 'v'), /成片地址/)
  await assert.rejects(run({}, 'v'), { taskFailed: true })
  await assert.rejects(run({}, 'v'), /410/)
  assert.deepEqual(ids, [])
  assert.deepEqual(assets, [last])
  assert.equal(calls.length, 5)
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

function sse(chunks) {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
}

const streamed = {
  chat: ['data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"第二段"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'],
  responses: ['event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"第一段"}\n\n',
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"第二段"}\n\n',
    'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":"第一段第二段"}]}]}}\n\n'],
  anthropic: ['data: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"第一段"}}\n\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"第二段"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
    'data: {"type":"message_stop"}\n\n'],
  gemini: ['data: {"candidates":[{"content":{"parts":[{"text":"第一段"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"第二段"}]},"finishReason":"STOP"}]}\n\n'],
}

for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
  test(protocol + ' streaming sets stream true, uses the stream endpoint and returns the joined deltas', async t => {
    const { api, replies, calls, config } = fixture(t, protocol)
    replies.push(sse(streamed[protocol]))
    const deltas = []
    const input = { prompt, stream: true }
    const text = await api.stream(prepare(config, input), {}, delta => deltas.push(delta))
    assert.equal(text, '第一段第二段')
    assert.equal(deltas.join(''), '第一段第二段')
    assert.equal(calls.length, 1)
    const body = JSON.parse(calls[0].body)
    if (protocol === 'gemini') {
      assert.equal(calls[0].url, base + '/models/demo:streamGenerateContent?alt=sse')
      assert.ok(!Object.hasOwn(body, 'stream'))
    } else assert.equal(body.stream, true)
  })
  test(protocol + ' non-streaming requests never set stream and keep the complete endpoint', () => {
    const config = profile(settings(protocol), null, vault)
    const spec = prepare(config, { prompt })
    assert.ok(!Object.hasOwn(spec, 'stream'))
    assert.ok(!Object.hasOwn(build(config, spec), 'stream'))
    assert.equal(endpoint(config, false, false), protocol === 'gemini' ? '/models/demo:generateContent' : providers[protocol].path)
  })
}

test('Streaming text requires an event-stream response and never retries or falls back to JSON', async t => {
  const { api, replies, calls } = fixture(t, 'chat')
  const config = profile(settings('chat'), null, vault)
  replies.push(Response.json({ choices: [{ message: { content: '完整但不能当流式' } }] }))
  await assert.rejects(api.stream(prepare(config, { prompt, stream: true }), {}, () => {}), /流式响应/)
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0].body).stream, true)
})

test('Streaming stops the response when a reflected credential is split across deltas', async t => {
  const { api, replies, key } = fixture(t, 'chat')
  const config = profile(settings('chat'), null, vault)
  const half = Math.floor(key.length / 2)
  replies.push(sse(['data: ' + JSON.stringify({ choices: [{ delta: { content: '前缀' + key.slice(0, half) } }] }) + '\n\n',
    'data: ' + JSON.stringify({ choices: [{ delta: { content: key.slice(half) + '后缀' } }] }) + '\n\n']))
  const deltas = []
  await assert.rejects(api.stream(prepare(config, { prompt, stream: true }), {}, delta => deltas.push(delta)), /返回内容异常/)
  assert.ok(!deltas.join('').includes(key.slice(0, 8)))
})

test('Streaming requires the stream flag before sending', async t => {
  const { api, calls } = fixture(t, 'chat')
  const config = profile(settings('chat'), null, vault)
  await assert.rejects(api.stream(prepare(config, { prompt }), {}, () => {}), /流式文本/)
  assert.deepEqual(calls, [])
})

const replySchema = {
  type: 'object',
  properties: { title: { type: 'string' }, score: { type: ['integer', 'null'] } },
  required: ['title', 'score'],
  additionalProperties: false,
}
const replyText = '{"title": "测试", "score": 3}'

for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
  test(protocol + ' structured output sends the protocol-specific schema field and keeps the raw JSON text', async t => {
    const { api, replies, calls, config } = fixture(t, protocol)
    const fields = { schema: replySchema }
    if (protocol === 'chat') replies.push({ choices: [{ message: { content: replyText }, finish_reason: 'stop' }] })
    if (protocol === 'responses') replies.push({ status: 'completed', output: [{ content: [{ type: 'output_text', text: replyText }] }] })
    if (protocol === 'anthropic') replies.push({ stop_reason: 'end_turn', content: [{ type: 'text', text: replyText }] })
    if (protocol === 'gemini') replies.push({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: replyText }] } }] })
    const result = await api.run(prepare(config, { prompt, ...fields }), fields, undefined, () => {})
    assert.deepEqual(result, { text: replyText })
    const body = JSON.parse(calls[0].body)
    if (protocol === 'chat') {
      assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: replySchema } })
    } else if (protocol === 'responses') {
      assert.deepEqual(body.text, { format: { type: 'json_schema', name: 'response', strict: true, schema: replySchema } })
    } else if (protocol === 'anthropic') {
      assert.deepEqual(body.output_config, { format: { type: 'json_schema', schema: replySchema } })
    } else {
      assert.equal(body.generationConfig.responseMimeType, 'application/json')
      assert.deepEqual(body.generationConfig.responseJsonSchema, replySchema)
    }
  })
  test(protocol + ' without a schema sends none of the structured fields', () => {
    const config = profile(settings(protocol), null, vault)
    const body = build(config, prepare(config, { prompt }))
    assert.equal(body.response_format, undefined)
    assert.equal(body.text, undefined)
    assert.equal(body.output_config, undefined)
    assert.equal(body.generationConfig?.responseMimeType, undefined)
    assert.equal(prepare(config, { prompt }).schema, undefined)
  })
}

test('Structured replies that are not JSON or violate the schema fail terminally and never echo the reply', async t => {
  const { replies, run, calls, key } = fixture(t, 'chat')
  const fields = { schema: replySchema }
  const send = content => replies.push({ choices: [{ message: { content }, finish_reason: 'stop' }] })
  send('这不是 JSON 回复')
  await assert.rejects(run(fields), error => error.terminal === true && /不是有效的 JSON/.test(error.message))
  send('这不是 JSON ' + key)
  await assert.rejects(run(fields), error => !error.message.includes(key))
  send('{"title": 1, "score": "高"}')
  await assert.rejects(run(fields), error => error.terminal === true && /不符合 JSON Schema/.test(error.message) && /\$\.title/.test(error.message))
  send('{"title": "只写一半"}')
  await assert.rejects(run(fields), error => error.terminal === true && /score 缺少必填字段/.test(error.message))
  send('{"title": "多写", "score": 1, "extra": true}')
  await assert.rejects(run(fields), error => error.terminal === true && /extra 不是/.test(error.message))
  send(replyText)
  assert.deepEqual(await run(fields), { text: replyText })
  assert.equal(calls.length, 6, 'a bad structured reply is never retried')
})

test('Prepare rejects schemas outside the common strict subset before any request is built', () => {
  const config = profile(settings('chat'), null, vault)
  for (const schema of [
    { type: 'string' },
    { type: 'object', properties: { a: { type: 'number', minimum: 0 } }, additionalProperties: false },
    { type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'b'], additionalProperties: false },
    { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true },
  ]) assert.throws(() => prepare(config, { prompt, schema }), ModelError)
  assert.deepEqual(prepare(config, { prompt, schema: replySchema }).schema, replySchema)
  assert.equal(prepare(config, { prompt, schema: undefined }).schema, undefined)
})

test('A streamed structured reply is checked after full completion and a bad one ends as a failure without retry', async t => {
  const { api, replies, calls, config } = fixture(t, 'chat')
  const chatText = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
  const stop = 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'
  replies.push(sse([chatText(replyText), stop]))
  const spec = prepare(config, { prompt, stream: true, schema: replySchema })
  assert.equal(await api.stream(spec, {}, () => {}), replyText)
  assert.deepEqual(JSON.parse(calls[0].body).response_format.json_schema.schema, replySchema)
  replies.push(sse([chatText('{"title": "缺字段"}'), stop]))
  await assert.rejects(api.stream(spec, {}, () => {}), error => error.terminal === true && /不符合 JSON Schema/.test(error.message))
  assert.equal(calls.length, 2)
})
