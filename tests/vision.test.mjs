import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { build, client, ModelError, prepare, profile } from '../desktop/inference.mjs'

const png = await readFile(new URL('../src/mark.png', import.meta.url))
const MiB = 1024 * 1024
const base = 'https://vision.test/v1'
const vault = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString() }
const messages = [
  { role: 'system', content: '按看到的内容回答。' },
  { role: 'user', content: '读出第一张图里的文字。' },
  { role: 'assistant', content: '图片中有一盏台灯。' },
  { role: 'user', content: '和第二张图比较光线。' },
]
const attachment = (overrides = {}) => ({ name: '参考图.png', bytes: png, ...overrides })
const configFor = (protocol, extras = {}) => ({ kind: 'text', protocol, base, model: 'vision-test', ...extras })
function fixture(t, protocol) {
  const key = randomBytes(24).toString('hex')
  const config = profile({ ...configFor(protocol), key }, null, vault)
  const calls = []
  const replies = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const headers = options.headers
    assert.ok(protocol === 'anthropic' ? headers['x-api-key'] === key && !headers.Authorization :
      protocol === 'gemini' ? headers['x-goog-api-key'] === key && !headers.Authorization : headers.Authorization === 'Bearer ' + key,
    'Model credential must use its protocol header')
    if (protocol === 'anthropic') assert.equal(headers['anthropic-version'], '2023-06-01')
    assert.equal(options.redirect, 'manual')
    calls.push({ url, method: options.method, body: options.body && JSON.parse(options.body) })
    assert.ok(replies.length, 'Unexpected model request')
    return Response.json(replies.shift())
  })
  const api = client(config, vault, new AbortController().signal)
  return { config, calls, replies, api, key,
    run: (input = {}) => api.run(prepare(config, { prompt: '描述这张图。', ...input }), input, null, () => {}) }
}

test('Vision requests remember only image metadata and keep each image on its original user turn', () => {
  const input = { messages, attachments: [attachment({ name: 'C:\\private\\sample.png', messageIndex: 1 }), attachment()] }
  const spec = prepare(configFor('chat'), input)
  assert.deepEqual(spec.attachments, [
    { name: 'sample.png', messageIndex: 1, mime: 'image/png', size: png.length },
    { name: '参考图.png', messageIndex: 3, mime: 'image/png', size: png.length },
  ])
  const stored = JSON.stringify(spec)
  assert.ok(!stored.includes(png.toString('base64')) && !stored.includes('bytes') && !stored.includes('private'))
  const body = build(configFor('chat'), spec, input)
  assert.equal(body.messages[1].content[1].image_url.url, 'data:image/png;base64,' + png.toString('base64'))
  assert.equal(body.messages[2].content, messages[2].content)
  assert.equal(body.messages[3].content[1].image_url.url, body.messages[1].content[1].image_url.url)
  assert.throws(() => build(configFor('chat'), spec, {}), /重新选择/ )
})

test('Vision rejects invalid roles, malformed or excessive pictures and oversized combined uploads before sending', () => {
  const config = configFor('responses')
  const verify = input => prepare(config, { prompt: '识别文字', ...input })
  for (const bad of [
    { messages: {} }, { messages: [] }, { messages: [null] }, { messages: [{ role: 'system', content: '无用户' }] },
    { attachments: {} }, { attachments: Array(5).fill(attachment()) },
    { attachments: [attachment({ bytes: new Uint8Array(20) })] },
    { attachments: [attachment({ bytes: new Uint8Array(8 * MiB + 1) })] },
    { messages, attachments: [attachment({ messageIndex: 0 })] },
    { messages, attachments: [attachment({ messageIndex: 2 })] },
    { messages, attachments: [attachment({ messageIndex: -1 })] },
    { messages, attachments: [attachment({ messageIndex: 9 })] },
    { messages, attachments: [attachment({ messageIndex: 1.5 })] },
  ]) assert.throws(() => verify(bad), ModelError)
  const large = Buffer.alloc(6 * MiB)
  png.copy(large)
  assert.throws(() => verify({ attachments: Array(4).fill(attachment({ bytes: large })) }), /20 MB/)
  assert.throws(() => prepare({ kind: 'image', protocol: 'images' }, { prompt: '画一盏灯', attachments: [attachment()] }), /仅文字/)
  assert.throws(() => prepare(configFor('gemini'), { messages: [...messages, { role: 'system', content: '移动系统消息' }] }), /系统指令/)
})

for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
  test(protocol + ' sends two user-turn images with the documented auth, endpoint and complete text response', async t => {
    const { config, calls, replies, run } = fixture(t, protocol)
    const text = '第一张光线更柔和。'
    const reply = protocol === 'chat' ? { choices: [{ finish_reason: 'stop', message: { content: [{ type: 'text', text }] } }] } :
      protocol === 'responses' ? { status: 'completed', output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text }] }] } :
      protocol === 'anthropic' ? { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text }] } :
      { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ thought: true, text: 'internal' }, { text }] } }] }
    replies.push(reply)
    const input = { messages, attachments: [attachment({ messageIndex: 1 }), attachment()], temperature: 0.5, maxTokens: 256 }
    assert.deepEqual(await run(input), { text })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    const body = calls[0].body
    const encoded = png.toString('base64')
    if (protocol === 'gemini') {
      assert.equal(calls[0].url, base + '/models/vision-test:generateContent')
      assert.deepEqual(body.systemInstruction, { parts: [{ text: messages[0].content }] })
      assert.deepEqual(body.contents.map(m => m.role), ['user', 'model', 'user'])
      assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: encoded } })
      assert.deepEqual(body.contents[2].parts[1], body.contents[0].parts[1])
      assert.deepEqual(body.generationConfig, { temperature: 0.5, maxOutputTokens: 256 })
      assert.ok(!body.model)
    } else if (protocol === 'anthropic') {
      assert.equal(calls[0].url, base + '/messages')
      assert.equal(body.system, messages[0].content)
      assert.deepEqual(body.messages.map(m => m.role), ['user', 'assistant', 'user'])
      assert.deepEqual(body.messages[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: encoded } })
      assert.equal(body.max_tokens, 256)
    } else {
      const wire = protocol === 'responses' ? body.input : body.messages
      assert.deepEqual(wire.map(m => m.role), messages.map(m => m.role))
      assert.equal(calls[0].url, base + (protocol === 'responses' ? '/responses' : '/chat/completions'))
      assert.deepEqual(wire[1].content[1], protocol === 'responses' ?
        { type: 'input_image', image_url: 'data:image/png;base64,' + encoded } :
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + encoded } })
      assert.equal(body[protocol === 'responses' ? 'max_output_tokens' : 'max_completion_tokens'], 256)
      if (protocol === 'responses') assert.equal(body.store, false)
    }
    assert.equal(config.kind, 'text')
  })
}

test('Anthropic and Gemini model discovery handles pagination and removes unsupported or credential-reflecting entries', async t => {
  for (const protocol of ['anthropic', 'gemini']) {
    const { api, calls, replies, key } = fixture(t, protocol)
    if (protocol === 'gemini') {
      replies.push({ nextPageToken: 'second page', models: [
        { name: 'models/vision-test', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embeddings', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/' + key, supportedGenerationMethods: ['generateContent'] },
      ] }, { models: [{ name: 'models/second', supportedGenerationMethods: ['generateContent'] }] })
    } else replies.push({ has_more: true, last_id: 'first/id', data: [{ id: 'vision-test' }, { id: key }] }, { has_more: false, data: [{ id: 'second' }] })
    assert.deepEqual(await api.models(), ['vision-test', 'second'])
    assert.equal(calls[0].url, base + '/models')
    assert.equal(calls[1].url, base + (protocol === 'gemini' ? '/models?pageToken=second+page' : '/models?after_id=first%2Fid'))
    assert.deepEqual(calls.map(c => c.method), ['GET', 'GET'])
    t.mock.restoreAll()
  }
})

test('Incomplete, refused, blocked and tool-only model responses cannot be saved as successful text', async t => {
  const cases = {
    chat: [
      { choices: [{ finish_reason: 'length', message: { content: '片段' } }] },
      { choices: [{ finish_reason: 'stop', message: { content: '片段', refusal: '拒绝' } }] },
      { choices: [{ finish_reason: 'stop', message: { content: '片段', tool_calls: [{ id: 'call' }] } }] },
    ],
    responses: [
      { status: 'incomplete', output_text: '片段' },
      { status: 'completed', output_text: '片段', output: [{ type: 'message', content: [{ type: 'refusal', refusal: '拒绝' }] }] },
      { status: 'completed', output_text: '片段', output: [{ type: 'function_call' }] },
    ],
    anthropic: [
      { stop_reason: 'max_tokens', content: [{ type: 'text', text: '片段' }] },
      { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] },
      { stop_reason: 'end_turn', content: [{ type: 'refusal' }, { type: 'text', text: '片段' }] },
    ],
    gemini: [
      { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '片段' }] } }] },
      { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] },
      { candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { name: 'tool' } }] } }] },
      { candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'internal' }] } }] },
    ],
  }
  for (const [protocol, values] of Object.entries(cases)) {
    const { replies, run, calls, key } = fixture(t, protocol)
    replies.push(...values)
    for (const value of values) await assert.rejects(run(), error => error instanceof ModelError && !error.message.includes(key))
    assert.equal(calls.length, values.length, 'Each request must happen once, without generation retries')
    t.mock.restoreAll()
  }
})

test('Text controls are optional and bounded; Gemini model resource names normalize without permitting routes', () => {
  const plain = prepare(configFor('chat'), { prompt: '写一个标题。', temperature: '', maxTokens: '' })
  assert.ok(!Object.hasOwn(plain, 'temperature') && !Object.hasOwn(plain, 'maxTokens'))
  const spec = prepare(configFor('anthropic'), { prompt: '写一个标题。', temperature: 0 })
  const body = build(configFor('anthropic'), spec)
  assert.equal(body.temperature, 0)
  assert.equal(body.max_tokens, 4096)
  for (const input of [{ temperature: -1 }, { temperature: 2.1 }, { temperature: 'bad' }, { maxTokens: 0 }, { maxTokens: 65537 }, { maxTokens: 2.5 }]) {
    assert.throws(() => prepare(configFor('chat'), { prompt: '标题', ...input }), ModelError)
  }
  assert.throws(() => prepare(configFor('anthropic'), { prompt: '标题', temperature: 1.1 }), /Claude 温度/)
  const input = { ...configFor('gemini'), key: randomBytes(24).toString('hex'), model: 'models/gemini-model' }
  assert.equal(profile(input, null, vault).model, 'gemini-model')
  for (const model of ['models/../../messages', 'demo:generateContent', 'a?key=b']) assert.throws(() => profile({ ...input, model }, null, vault), /Gemini/)
})
