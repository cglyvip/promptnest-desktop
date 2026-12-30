import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { createCertificate, stageRuntime } from './tls-fixture.mjs'

const box = await sandbox()
const packaged = process.env.PROMPTNEST_PACKAGE
const archive = packaged ? resolve(dirname(packaged), 'resources/app.asar') : ''
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-stream-' + randomUUID() : box.path('stream.sock')
const key = randomBytes(32).toString('hex')
const models = { chat: 'stream-chat-test', responses: 'stream-responses-test', anthropic: 'stream-anthropic-test', gemini: 'stream-gemini-test' }
const first = '第一段先到，'
const rest = '第二段随后完整抵达。'
const full = first + rest
const calls = []
const requestBodies = []
const faults = []
let scenario
let session, page

const button = name => page.getByRole('button', { name, exact: true })
const field = name => page.getByLabel(name, { exact: true })
const history = () => page.evaluate(() => window.nest.ai.history(0))

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function openChunks(protocol) {
  if (protocol === 'anthropic') return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  ]
  return []
}

function deltaChunks(protocol, text) {
  if (protocol === 'chat') return ['data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n']
  if (protocol === 'responses') return ['event: response.output_text.delta\ndata: ' + JSON.stringify({ type: 'response.output_text.delta', delta: text }) + '\n\n']
  if (protocol === 'anthropic') return ['event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) + '\n\n']
  return ['data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] }) + '\n\n']
}

function closeChunks(protocol, whole) {
  if (protocol === 'chat') return ['data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n']
  if (protocol === 'responses') return ['event: response.completed\ndata: ' + JSON.stringify({
    type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: whole }] }] },
  }) + '\n\n']
  if (protocol === 'anthropic') return [
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ]
  return ['data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }] }) + '\n\n']
}

function protocolFor(url) {
  if (url === '/text/v1/chat/completions') return 'chat'
  if (url === '/text/v1/responses') return 'responses'
  if (url === '/text/v1/messages') return 'anthropic'
  if (url.startsWith('/text/v1beta/models/' + models.gemini + ':streamGenerateContent')) return 'gemini'
  return ''
}

const server = createServer(await createCertificate(box))
server.on('request', async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks).toString('utf8')
  const protocol = protocolFor(req.url)
  try {
    assert.ok(req.socket.encrypted && req.socket.servername === 'promptnest.test')
    assert.ok(protocol, 'Unexpected route ' + req.url)
    const headers = req.headers
    if (protocol === 'anthropic') assert.equal(headers['x-api-key'], key)
    else if (protocol === 'gemini') assert.equal(headers['x-goog-api-key'], key)
    else assert.equal(headers.authorization, 'Bearer ' + key)
    assert.equal(headers['content-type'], 'application/json')
    const data = JSON.parse(body)
    if (protocol === 'gemini') assert.ok(req.url.includes('/' + models.gemini + ':streamGenerateContent?alt=sse'))
    else assert.equal(data.model, models[protocol])
    requestBodies.push(data)
    calls.push(req.method + ' ' + req.url)
    assert.ok(scenario && scenario.protocol === protocol, 'Unexpected stream request for ' + protocol)
    assert.equal(req.method, 'POST')
    if (scenario.mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: '完整回复' }, finish_reason: 'stop' }] }))
      return
    }
    if (protocol === 'chat' || protocol === 'responses' || protocol === 'anthropic') assert.equal(data.stream, true)
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
    const initial = scenario
    for (const piece of [...openChunks(protocol), ...deltaChunks(protocol, initial.first)]) res.write(piece)
    if (initial.mode === 'gated') {
      const closed = new Promise(done => res.on('close', done))
      await Promise.race([initial.gate.promise, closed])
      if (res.destroyed) return
      for (const piece of deltaChunks(protocol, rest)) res.write(piece)
      for (const piece of closeChunks(protocol, full)) res.write(piece)
      res.end()
    } else if (initial.mode === 'abort') {
      await initial.gate.promise
      res.destroy()
    } else {
      for (const piece of deltaChunks(protocol, rest)) res.write(piece)
      for (const piece of closeChunks(protocol, full)) res.write(piece)
      res.end()
    }
  } catch (error) {
    faults.push(error.message)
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
  const widths = await page.locator('dialog[open],dialog[open] .modal-body,dialog[open] .modal-foot,.ai-params,.ai-footer,.ai-target,.ai-settings,.ai-tools')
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
  if (!await field('逐段显示回复').isChecked()) await field('逐段显示回复').check()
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
  await field('逐段显示回复').check()
  console.log('PASS streaming option is available for text and protocol settings save')

  // 1) Gated stream: partial text must appear before the response completes.
  const gate = deferred()
  scenario = { protocol: 'chat', first, gate, mode: 'gated' }
  await send('写一段开场白。')
  await page.locator('.ai-answer').filter({ hasText: first }).waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), first)
  assert.ok(await page.locator('.ai-stream-note').isVisible())
  assert.match(await page.locator('.ai-stream-note').innerText(), /正在逐段接收回复/)
  assert.equal(await button('复制文本').isDisabled(), true)
  assert.equal(await button('存入提示词库').isDisabled(), true)
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await page.setViewportSize({ width: 1400, height: 875 })
  await page.screenshot({ path: 'test-results/text-stream-partial.png' })
  gate.resolve()
  await page.locator('.ai-answer').filter({ hasText: full }).waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), full)
  await page.locator('.ai-badge.done').waitFor()
  await page.locator('.ai-stream-note').waitFor({ state: 'hidden' })
  assert.equal(await button('复制文本').isDisabled(), false)
  let rows = await history()
  assert.equal(rows[0].state, 'done')
  let detail = await page.evaluate(id => window.nest.ai.detail(id), rows[0].id)
  assert.equal(detail.text, full)
  assert.equal(detail.request.stream, true)
  console.log('PASS gated chat stream shows live partial text, keeps actions locked until done, and saves the full reply')

  // 2) Stop after partial: partial retained, job uncertain, no retry.
  const stopGate = deferred()
  scenario = { protocol: 'chat', first, gate: stopGate, mode: 'gated' }
  await button('继续创作').click()
  await send('再写一段，我要中途停止。')
  await page.locator('.ai-answer').filter({ hasText: first }).waitFor()
  await button('停止等待').click()
  await page.getByText('结果待核实', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), first)
  await page.getByText(/已收下的部分文字保存在本机/).first().waitFor()
  rows = await history()
  assert.equal(rows[0].state, 'unknown')
  assert.equal(await page.locator('.ai-answer').innerText(), first)
  console.log('PASS stopping a live stream keeps received text and marks the job uncertain')

  // 3) Disconnect mid-stream: partial retained, uncertain, single request only.
  const abortGate = deferred()
  scenario = { protocol: 'chat', first, gate: abortGate, mode: 'abort' }
  await button('继续创作').click()
  await send('连接会断开的请求。')
  await page.locator('.ai-answer').filter({ hasText: first }).waitFor()
  abortGate.resolve()
  await page.getByText('结果待核实', { exact: true }).first().waitFor()
  await page.getByText(/已收下的部分文字保存在本机/).first().waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), first)
  const chatPosts = calls.filter(call => call === 'POST /text/v1/chat/completions').length
  assert.equal(chatPosts, 3, 'each stream request must be sent once')
  await close()
  await open()
  await button('AI 创作').click()
  await button('生成记录').click()
  await page.locator('.ai-row').first().click()
  await page.locator('.ai-answer').waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), first)
  await page.getByText('结果待核实', { exact: true }).first().waitFor()
  assert.equal(calls.filter(call => call === 'POST /text/v1/chat/completions').length, 3, 'reopening must not resend')
  await page.screenshot({ path: 'test-results/text-stream-restart.png' })
  console.log('PASS a mid-stream disconnect and app restart keep partial text, never resend, and stay uncertain')

  // 4) Responses, Anthropic and Gemini complete streams through the same UI.
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  for (const protocol of ['responses', 'anthropic', 'gemini']) {
    await button('AI 创作').click()
    await configureText(protocol)
    scenario = { protocol, first, mode: 'plain' }
    await send('用 ' + protocol + ' 流式回答。')
    await page.locator('.ai-answer').filter({ hasText: full }).waitFor({ timeout: 10000 })
    assert.equal(await page.locator('.ai-answer').innerText(), full)
    await page.locator('.ai-badge.done').waitFor()
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  }
  assert.equal(calls.length, 6)
  assert.deepEqual(faults, [])
  console.log('PASS Responses, Anthropic and Gemini all stream through their own protocols with the same UI')

  // 5) The stream field is only sent when the option is checked.
  await button('AI 创作').click()
  await configureText('chat')
  const requestCount = calls.length
  scenario = { protocol: 'chat', mode: 'json' }
  await field('发送内容').fill('不逐段显示。')
  await openTextOptions()
  await field('逐段显示回复').uncheck()
  await button('确认生成文本').click()
  await page.locator('.ai-answer').filter({ hasText: '完整回复' }).waitFor()
  assert.equal(requestBodies.at(-1).stream, undefined)
  assert.equal(calls.length, requestCount + 1)
  const lastDetail = await page.evaluate(async () => {
    const rows = await window.nest.ai.history(0)
    return window.nest.ai.detail(rows[0].id)
  })
  assert.equal(lastDetail.request.stream, undefined)
  console.log('PASS non-streaming requests never set the stream flag')
  console.log('PASS ' + (archive ? 'packaged archive' : 'development') + ' text streaming end to end')
} catch (cause) {
  if (page && !page.isClosed()) {
    console.log(await page.locator('dialog .error,.ai-badge').allTextContents())
    console.log(calls, faults)
    await page.screenshot({ path: 'test-results/text-stream-failure.png' })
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
