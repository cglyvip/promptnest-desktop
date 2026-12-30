import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { createCertificate, stageRuntime } from './tls-fixture.mjs'

const box = await sandbox()
const packaged = process.env.PROMPTNEST_PACKAGE
const archive = packaged ? resolve(dirname(packaged), 'resources/app.asar') : ''
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-structured-' + randomUUID() : box.path('structured.sock')
const key = randomBytes(32).toString('hex')
const models = { chat: 'structured-chat-test', responses: 'structured-responses-test', anthropic: 'structured-anthropic-test', gemini: 'structured-gemini-test' }
const schema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    score: { type: ['integer', 'null'] },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'score', 'tags'],
  additionalProperties: false,
}
const good = JSON.stringify({ title: '结构化标题', score: 8, tags: ['甲', '乙'] })
const calls = []
const bodies = []
let scenario = null
let session, page

const button = name => page.getByRole('button', { name, exact: true })
const field = name => page.getByLabel(name, { exact: true })
const history = () => page.evaluate(() => window.nest.ai.history(0))

function replyFor(protocol, text) {
  if (protocol === 'chat') return { choices: [{ message: { content: text }, finish_reason: 'stop' }] }
  if (protocol === 'responses') return { status: 'completed', output: [{ content: [{ type: 'output_text', text }] }] }
  if (protocol === 'anthropic') return { stop_reason: 'end_turn', content: [{ type: 'text', text }] }
  return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }
}
function protocolFor(url) {
  if (url === '/text/v1/chat/completions') return 'chat'
  if (url === '/text/v1/responses') return 'responses'
  if (url === '/text/v1/messages') return 'anthropic'
  if (url === '/text/v1beta/models/' + models.gemini + ':generateContent') return 'gemini'
  return ''
}

const server = createServer(await createCertificate(box))
server.on('request', async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const bodyText = Buffer.concat(chunks).toString('utf8')
  try {
    const protocol = protocolFor(req.url)
    assert.equal(protocol, scenario?.protocol, 'Unexpected route ' + req.url)
    assert.ok(req.socket.encrypted && req.socket.servername === 'promptnest.test')
    assert.equal(req.method, 'POST')
    const data = JSON.parse(bodyText)
    bodies.push(data)
    calls.push(protocol)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(replyFor(protocol, scenario.reply)))
  } catch (error) {
    scenario = scenario || {}
    scenario.faults = [...(scenario.faults || []), error.message]
    try { res.writeHead(400); res.end() } catch {}
  }
})

async function open() {
  session = await launch(box.path('profile'), true, {
    PROMPTNEST_TEST_FLASH: '1', PROMPTNEST_TEST_PIPE: socketPath,
    PROMPTNEST_TEST_CA: box.path('temporary.crt'), PROMPTNEST_TEST_ASAR: archive,
  })
  page = session.page
  if (archive) assert.equal(fileURLToPath(page.url()), join(archive, 'dist/index.html'))
  await page.setViewportSize({ width: 1400, height: 875 })
}
async function close() {
  if (!session) return
  const active = session
  session = null
  await active.close()
  assert.deepEqual(active.errors, [])
}
async function layout() {
  const widths = await page.locator('dialog[open],dialog[open] .modal-body,dialog[open] .modal-foot,.ai-params,.ai-footer,.ai-target,.ai-settings,.ai-schema,.ai-tools')
    .evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
      .map(el => [el.className, el.scrollWidth, el.clientWidth]))
  assert.deepEqual(widths, [])
}
async function configureText(protocol) {
  await button('接口设置').click()
  const dialog = page.getByRole('dialog', { name: '模型接口' })
  await dialog.getByRole('button', { name: '文本', exact: true }).click()
  await field('接口协议').selectOption(protocol)
  await field('API 基础地址').fill('https://promptnest.test/text/' + (protocol === 'gemini' ? 'v1beta' : 'v1'))
  await field('模型 ID').fill(models[protocol])
  await field('API 密钥').fill(key)
  await button('保存文本接口').click()
  await page.getByText(/文本接口已保存/).waitFor()
  await button('完成').click()
  await page.getByRole('dialog', { name: '模型接口' }).waitFor({ state: 'hidden' })
}
async function openTextOptions() {
  if (!await page.locator('.ai-text-options[open]').count()) await page.getByText('文字生成参数（可选）').click()
}
async function send(prompt) {
  await field('发送内容').fill(prompt)
  await openTextOptions()
  await button('确认生成文本').click()
}

try {
  if (archive) await stageRuntime(box, packaged, archive)
  server.listen(socketPath)
  await once(server, 'listening')
  await open()
  await button('AI 创作').click()
  await configureText('chat')
  await openTextOptions()
  console.log('PASS structured option is available for text')

  // 1) Local Schema validation happens before any request.
  await field('按 JSON 结构回复').check()
  await field('JSON Schema').fill('{broken')
  await send('坏 Schema。')
  await page.getByText(/JSON Schema 不是有效的 JSON/).waitFor()
  assert.equal(calls.length, 0)
  await field('JSON Schema').fill(JSON.stringify({ type: 'object', properties: { a: { type: 'number', minimum: 0 } }, additionalProperties: false }))
  await button('确认生成文本').click()
  await page.getByText(/不支持|不支持的 JSON Schema 关键字/).waitFor()
  assert.equal(calls.length, 0)
  await field('JSON Schema').fill(JSON.stringify({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true }))
  await button('确认生成文本').click()
  await page.getByRole('alert').filter({ hasText: 'additionalProperties' }).waitFor()
  assert.equal(calls.length, 0)
  console.log('PASS invalid or non-strict schemas are rejected locally without any request')

  // 2) A good schema is sent in the chat request and the result is checked and saved.
  await field('JSON Schema').fill(JSON.stringify(schema))
  scenario = { protocol: 'chat', reply: good }
  await send('请输出标题、分数、标签。')
  await page.locator('.ai-answer').waitFor()
  await page.locator('.ai-badge.done').waitFor()
  assert.equal(bodies.at(-1).response_format.json_schema.schema.title, undefined)
  assert.deepEqual(bodies.at(-1).response_format.json_schema.schema, schema)
  assert.equal(bodies.at(-1).response_format.type, 'json_schema')
  const shown = await page.locator('.ai-answer').innerText()
  assert.equal(shown, JSON.stringify(JSON.parse(good), null, 2))
  await page.locator('.ai-schema-note').waitFor()
  assert.equal(await page.locator('.ai-schema-note').innerText(), '已按 JSON Schema 在本地校验通过。')
  await page.getByText('查看提交内容和参数').click()
  await page.locator('.ai-schema-receipt summary').click()
  assert.ok((await page.locator('.ai-schema-receipt').innerText()).includes('"title"'))
  assert.ok((await page.locator('.ai-receipt').innerText()).includes('结构化 JSON'))
  let rows = await history()
  assert.equal(rows[0].state, 'done')
  let detail = await page.evaluate(id => window.nest.ai.detail(id), rows[0].id)
  assert.equal(detail.text, good)
  assert.deepEqual(detail.request.schema, schema)
  assert.equal(detail.structured, true)
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await page.setViewportSize({ width: 1400, height: 875 })
  await page.screenshot({ path: 'test-results/structured-result.png' })
  console.log('PASS a valid chat schema is sent, validated locally and shown with a receipt')

  // 3) A reply breaking the schema is a terminal failure, not a done job.
  scenario = { protocol: 'chat', reply: JSON.stringify({ title: '只有标题', score: '不是数字', tags: [] }) }
  await button('继续创作').click()
  await send('错误类型。')
  await page.locator('.ai-badge.failed').waitFor()
  await page.getByText(/不符合 JSON Schema/).first().waitFor()
  const failed = (await history())[0]
  assert.equal(failed.state, 'failed')
  assert.equal((await page.locator('.ai-answer').count()), 0)

  scenario = { protocol: 'chat', reply: '不是 JSON' }
  await button('继续创作').click()
  await send('非 JSON。')
  await page.locator('.ai-badge.failed').waitFor()
  await page.getByText(/不是有效的 JSON/).first().waitFor()
  console.log('PASS non-JSON and schema-violating replies become terminal failures without retry')

  // Closing and reopening remembers the result but sends nothing.
  const callCount = calls.length
  await close()
  await open()
  await button('AI 创作').click()
  await button('生成记录').click()
  await page.locator('.ai-row').filter({ hasText: '已完成' }).first().click()
  await page.locator('.ai-answer').waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), JSON.stringify(JSON.parse(good), null, 2))
  await page.locator('.ai-schema-note').waitFor()
  assert.equal(calls.length, callCount, 'reopening a record must not resend')
  await page.screenshot({ path: 'test-results/structured-restart.png' })
  console.log('PASS a stored structured result survives restart and is never resent')

  // 4) The other three protocols receive their own structured fields.
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  for (const protocol of ['responses', 'anthropic', 'gemini']) {
    await button('AI 创作').click()
    await configureText(protocol)
    await openTextOptions()
    await field('按 JSON 结构回复').check()
    await field('JSON Schema').fill(JSON.stringify(schema))
    scenario = { protocol, reply: good }
    await send('用 ' + protocol + ' 输出结构化结果。')
    await page.locator('.ai-badge.done').waitFor({ timeout: 10000 })
    assert.equal(await page.locator('.ai-answer').innerText(), JSON.stringify(JSON.parse(good), null, 2))
    const body = bodies.at(-1)
    if (protocol === 'responses') assert.deepEqual(body.text.format.schema, schema)
    else if (protocol === 'anthropic') assert.deepEqual(body.output_config.format.schema, schema)
    else {
      assert.equal(body.generationConfig.responseMimeType, 'application/json')
      assert.deepEqual(body.generationConfig.responseJsonSchema, schema)
    }
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  }
  console.log('PASS Responses, Anthropic and Gemini send their own structured fields and share the same validation UI')

  // 5) Without the option no structured field is sent, even when a schema draft was typed before.
  await button('AI 创作').click()
  await configureText('chat')
  await field('发送内容').fill('普通文本。')
  await openTextOptions()
  scenario = { protocol: 'chat', reply: '普通完整回复' }
  await button('确认生成文本').click()
  await page.locator('.ai-answer').filter({ hasText: '普通完整回复' }).waitFor()
  assert.equal(bodies.at(-1).response_format, undefined)
  assert.equal(bodies.at(-1).text, undefined)
  console.log('PASS without the option no structured field is sent')
  assert.deepEqual(scenario.faults ?? [], [])
  console.log('PASS ' + (archive ? 'packaged archive' : 'development') + ' structured output end to end')
} catch (cause) {
  if (page && !page.isClosed()) {
    console.log(await page.locator('dialog .error,.ai-badge').allTextContents())
    console.log(calls, scenario)
    await page.screenshot({ path: 'test-results/structured-failure.png' })
  }
  throw cause
} finally {
  try { await close() }
  finally {
    server.closeAllConnections()
    server.close()
    await box.clean()
  }
}
