import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { createCertificate, stageRuntime } from './tls-fixture.mjs'

// Every request uses a disposable TLS certificate and a local named pipe.
// No model account, real media, application profile or system clipboard is used.
const box = await sandbox()
const packaged = process.env.PROMPTNEST_PACKAGE
const archive = packaged ? resolve(dirname(packaged), 'resources/app.asar') : ''
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-workflow-' + randomUUID() : box.path('workflow.sock')
const keys = Object.fromEntries(['chat', 'vision', 'responses', 'anthropic', 'gemini', 'image', 'video']
  .map(kind => [kind, randomBytes(32).toString('hex')]))
const names = { chat: '日常文字', vision: '文字与图片理解', responses: 'Responses 看图', anthropic: 'Claude 看图', gemini: 'Gemini 看图' }
const models = { chat: 'chat-text-test', vision: 'chat-vision-test', responses: 'responses-vision-test', anthropic: 'claude-vision-test', gemini: 'gemini-vision-test' }
const originalPrompt = '识别两张图片的颜色，并写一段用于生成台灯图片的中文提示词。'
const firstAnswer = '深蓝背景中的橙色台灯，白瓷杯置于木桌上，竖构图，柔和侧光。'
const followUp = '把台灯改成暖黄色，保留竖构图，并只输出可以直接生图的文字。'
const refinedAnswer = '深蓝背景中的暖黄色台灯，白瓷杯置于木桌上，竖构图，柔和侧光。'
const editPrompt = '让画面中的台灯更明亮，保留木桌、白瓷杯和竖构图。'
const imageQuestion = '描述刚生成的图片，核对台灯与杯子的位置。'
const frameQuestion = '识别取出的这一帧，并给出一句续拍建议。'
const replies = {
  chat: '这是一段适合台灯产品介绍的中文文案。',
  image: '台灯位于画面中央，白瓷杯放在木桌上。',
  frame: '保持蓝色背景和暖色主体，下一段镜头缓慢推进。',
  responses: 'Responses 已读取参考图并返回中文描述。',
  anthropic: 'Claude 已读取参考图并返回中文描述。',
  gemini: 'Gemini 已读取参考图并返回中文描述。',
}
const calls = []
const faults = []
let firstVisionImages
let session, page, server
const button = name => page.getByRole('button', { name, exact: true })
const field = name => page.getByLabel(name, { exact: true })
const history = () => page.evaluate(() => window.nest.ai.history(0))
const publicProfiles = () => page.evaluate(() => window.nest.ai.profiles())
const presets = () => page.evaluate(() => window.nest.ai.presets())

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
  const overflow = await page.locator('dialog[open],dialog[open] .modal-body,dialog[open] .modal-foot,.ai-params,.ai-footer,.ai-target,.ai-settings,.ai-tools')
    .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
      .map(el => [el.className, el.scrollWidth, el.clientWidth]))
  assert.deepEqual(overflow, [])
}
async function textResult(text) {
  await page.locator('.ai-answer').filter({ hasText: text }).waitFor({ timeout: 10000 })
  assert.equal(await page.locator('.ai-answer').innerText(), text)
}
async function fillInterface(kind, protocol, model, key) {
  const labels = { text: '文本', image: '图片', video: '视频' }
  await page.getByRole('dialog', { name: '模型接口' }).getByRole('button', { name: labels[kind], exact: true }).click()
  await field('接口协议').selectOption(protocol)
  await field('API 基础地址').fill('https://promptnest.test/' + kind + (protocol === 'gemini' ? '/v1beta' : '/v1'))
  await field('模型 ID').fill(model)
  await field('API 密钥').fill(key)
}
async function saveTextPreset(kind, protocol) {
  await fillInterface('text', protocol, models[kind], keys[kind])
  await field('模型配置名称').fill(names[kind])
  await button('保存为新配置').click()
  await page.waitForFunction(name => window.nest.ai.presets().then(rows => rows.some(row => row.name === name)), names[kind])
  await page.waitForFunction(() => document.querySelector('input[aria-label="API 密钥"]')?.value === '')
}
async function chooseTextPreset(kind) {
  const row = (await presets()).find(preset => preset.name === names[kind])
  assert.ok(row, 'The saved model configuration must exist')
  await field('切换模型配置').selectOption(row.id)
  await page.waitForFunction(model => window.nest.ai.profiles().then(configs => configs.text.model === model), models[kind])
}
function pngURI(value) {
  assert.match(value, /^data:image\/png;base64,/)
  const bytes = Buffer.from(value.slice(value.indexOf(',') + 1), 'base64')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(bytes.length > 100)
  return value
}
function assertAuth(headers, kind, header = 'authorization') {
  assert.equal(headers[header], (header === 'authorization' ? 'Bearer ' : '') + keys[kind], 'The selected configuration must use its own credential')
  if (header !== 'authorization') assert.ok(!headers.authorization)
}
async function useVisionPreset(kind, expected) {
  await button('继续创作').click()
  await button('文本').click()
  await chooseTextPreset(kind)
  while (await button('移除理解图片 1').count()) await button('移除理解图片 1').click()
  await field('发送内容').fill('识别这一张图片，并返回一句中文描述。')
  await field('添加理解图片').setInputFiles(box.path('sample.png'))
  await button('移除理解图片 1').waitFor()
  await button('确认生成文本').click()
  await textResult(expected)
}

try {
  if (archive) await stageRuntime(box, packaged, archive)
  const sample = async (name, color, args) => {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x163653:s=180x320:d=1:r=25',
      '-vf', 'drawbox=x=40:y=130:w=100:h=90:color=' + color + ':t=fill', ...args, box.path(name)], { windowsHide: true })
    return readFile(box.path(name))
  }
  const png = await sample('sample.png', '0xe68038', ['-frames:v', '1'])
  const editedPng = await sample('edited.png', '0xe6bd38', ['-frames:v', '1'])
  const video = await sample('clip.mp4', '0xe6bd38', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'])
  server = createServer(await createCertificate(box))
  server.on('request', async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    const { method, url, headers } = req
    calls.push({ method, url })
    const reply = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    try {
      assert.ok(req.socket.encrypted && req.socket.servername === 'promptnest.test')
      assert.ok(!url.includes(keys.gemini), 'Credentials must not appear in the request URL')
      if (url === '/video/v1/videos/workflow_clip/content') {
        assert.equal(method, 'GET')
        assertAuth(headers, 'video')
        res.writeHead(200, { 'Content-Type': 'video/mp4' })
        return res.end(video)
      }
      if (url.startsWith('/image/v1/')) {
        assert.equal(method, 'POST')
        assertAuth(headers, 'image')
        if (url === '/image/v1/images/edits') {
          const form = await new Response(bytes, { headers: { 'Content-Type': headers['content-type'] } }).formData()
          assert.equal(form.get('model'), 'workflow-image')
          assert.equal(form.get('prompt'), editPrompt)
          const image = form.get('image')
          assert.equal(image.type, 'image/png')
          assert.ok(image.size > 100)
          return reply({ data: [{ b64_json: editedPng.toString('base64') }] })
        }
        assert.equal(url, '/image/v1/images/generations')
        const body = JSON.parse(bytes)
        assert.equal(body.model, 'workflow-image')
        assert.equal(body.prompt, refinedAnswer)
        assert.equal(body.n, 1)
        return reply({ data: [{ b64_json: png.toString('base64') }] })
      }
      if (url === '/video/v1/videos') {
        assert.equal(method, 'POST')
        assertAuth(headers, 'video')
        const form = await new Response(bytes, { headers: { 'Content-Type': headers['content-type'] } }).formData()
        assert.equal(form.get('model'), 'workflow-video')
        assert.equal(form.get('seconds'), '4')
        assert.equal(form.get('size'), '180x320')
        assert.match(form.get('prompt'), /镜头缓慢推进/)
        assert.equal(form.get('input_reference').type, 'image/png')
        assert.ok(form.get('input_reference').size > 100)
        return reply({ id: 'workflow_clip', status: 'completed' })
      }
      assert.equal(method, 'POST')
      const body = JSON.parse(bytes)
      if (url === '/text/v1/chat/completions') {
        assertAuth(headers, body.model === models.chat ? 'chat' : 'vision')
        if (body.model === models.chat) {
          assert.deepEqual(body.messages.map(message => message.role), ['user'])
          assert.equal(typeof body.messages[0].content, 'string')
          return reply({ choices: [{ message: { role: 'assistant', content: replies.chat }, finish_reason: 'stop' }] })
        }
        assert.equal(body.model, models.vision)
        const first = body.messages[0]
        assert.equal(first.role, 'user')
        assert.ok(Array.isArray(first.content))
        const images = first.content.filter(part => part.type === 'image_url').map(part => pngURI(part.image_url.url))
        const prompt = first.content.find(part => part.type === 'text').text
        let answer
        if (prompt === originalPrompt) {
          assert.equal(images.length, 2)
          assert.notEqual(images[0], images[1], 'Distinct image attachments must preserve order and content')
          if (body.messages.length === 1) {
            firstVisionImages = images
            answer = firstAnswer
          } else {
            assert.deepEqual(body.messages.map(message => message.role), ['user', 'assistant', 'user'])
            assert.deepEqual(images, firstVisionImages, 'A follow-up must retain images on the original user turn')
            assert.equal(body.messages[1].content, firstAnswer)
            assert.equal(body.messages[2].content, followUp)
            answer = refinedAnswer
          }
        } else {
          assert.equal(images.length, 1)
          assert.ok([imageQuestion, frameQuestion].includes(prompt), 'The image hand-off must preserve the requested question')
          answer = prompt === imageQuestion ? replies.image : replies.frame
        }
        return reply({ choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }] })
      }
      if (url === '/text/v1/responses') {
        assertAuth(headers, 'responses')
        assert.equal(body.model, models.responses)
        assert.equal(body.store, false)
        assert.equal(body.input[0].role, 'user')
        assert.ok(body.input[0].content.some(part => part.type === 'input_text'))
        pngURI(body.input[0].content.find(part => part.type === 'input_image').image_url)
        return reply({ status: 'completed', output: [{ type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: replies.responses }] }] })
      }
      if (url === '/text/v1/messages') {
        assertAuth(headers, 'anthropic', 'x-api-key')
        assert.equal(headers['anthropic-version'], '2023-06-01')
        assert.equal(body.model, models.anthropic)
        assert.ok(body.max_tokens > 0)
        const image = body.messages[0].content.find(part => part.type === 'image')
        assert.equal(image.source.type, 'base64')
        assert.equal(image.source.media_type, 'image/png')
        pngURI('data:image/png;base64,' + image.source.data)
        return reply({ id: 'msg_workflow', type: 'message', role: 'assistant', model: models.anthropic,
          content: [{ type: 'text', text: replies.anthropic }], stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 12 } })
      }
      if (url === '/text/v1beta/models/' + models.gemini + ':generateContent') {
        assertAuth(headers, 'gemini', 'x-goog-api-key')
        assert.equal(body.contents[0].role, 'user')
        const image = body.contents[0].parts.find(part => part.inlineData)?.inlineData
        assert.equal(image?.mimeType, 'image/png')
        pngURI('data:image/png;base64,' + image.data)
        return reply({ candidates: [{ content: { role: 'model', parts: [{ text: replies.gemini }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 12 } })
      }
      throw new Error('Unexpected creative workflow route: ' + method + ' ' + url)
    } catch (error) {
      faults.push(error.message)
      res.writeHead(400)
      res.end()
    }
  })
  server.listen(socketPath)
  await once(server, 'listening')
  await open()
  await button('AI 创作').click()
  await button('接口设置').click()
  await saveTextPreset('vision', 'chat')
  await saveTextPreset('responses', 'responses')
  await saveTextPreset('anthropic', 'anthropic')
  await saveTextPreset('gemini', 'gemini')
  await saveTextPreset('chat', 'chat')
  await fillInterface('image', 'images', 'workflow-image', keys.image)
  await button('保存图片接口').click()
  await page.waitForFunction(() => window.nest.ai.profiles().then(configs => configs.image?.model === 'workflow-image'))
  await fillInterface('video', 'videos', 'workflow-video', keys.video)
  await button('保存视频接口').click()
  await page.waitForFunction(() => window.nest.ai.profiles().then(configs => configs.video?.model === 'workflow-video'))
  await button('完成').click()
  await chooseTextPreset('chat')
  await field('发送内容').fill('写一段用于产品介绍的中文文案。')
  await button('确认生成文本').click()
  await textResult(replies.chat)
  console.log('PASS named text configurations and normal text generation')

  await button('继续创作').click()
  await chooseTextPreset('vision')
  await field('发送内容').fill(originalPrompt)
  await field('添加理解图片').setInputFiles([box.path('sample.png'), box.path('edited.png')])
  await button('移除理解图片 2').waitFor()
  await layout()
  await button('确认生成文本').click()
  await textResult(firstAnswer)
  await button('继续对话').click()
  await field('追问内容').fill(followUp)
  await button('确认生成文本').click()
  await textResult(refinedAnswer)
  await button('存入提示词库').click()
  await button('已存入提示词库').waitFor()
  await button('用作生图词').click()
  assert.equal(await field('发送内容').inputValue(), refinedAnswer)
  await button('确认生成图片').click()
  await page.getByAltText('生成图片预览').waitFor()
  await button('导出 PNG').click()
  await page.locator('.toast').filter({ hasText: '已导出原文件' }).waitFor()
  assert.ok((await readFile(box.path('profile/export.png'))).equals(png))
  console.log('PASS two-image understanding, retained visual conversation, archive and text-to-image generation')

  await button('理解这张图片').click()
  await field('发送内容').fill(imageQuestion)
  await button('移除理解图片 1').waitFor()
  await button('确认生成文本').click()
  await textResult(replies.image)
  await page.getByRole('dialog', { name: '生成结果', exact: true }).getByRole('button', { name: '生成记录', exact: true }).click()
  await page.locator('.ai-row').filter({ has: page.locator('.ai-icon.image') }).first().click()
  await button('继续改图').click()
  await field('发送内容').fill(editPrompt)
  await page.getByAltText('待发送参考图').waitFor()
  await button('确认生成图片').click()
  await button('设为首帧并进入视频').click()
  await page.getByAltText('首帧', { exact: true }).waitFor()
  await field('主要动作').fill('镜头缓慢推进，杯子与台灯保持稳定。')
  await field('时长（秒）').fill('4')
  await button('生成视频').click()
  await page.getByAltText('待发送首帧').waitFor()
  await field('生成尺寸').fill('180x320')
  await button('确认生成视频').click()
  await button('导出 MP4').waitFor({ timeout: 11000 })
  await page.waitForFunction(() => {
    const video = document.querySelector('video.ai-view')
    return video?.videoWidth === 180 && video?.videoHeight === 320 && video.readyState >= 2
  })
  await button('导出 MP4').click()
  await page.locator('.toast').filter({ hasText: '已导出原文件' }).waitFor()
  assert.ok((await readFile(box.path('profile/export.mp4'))).equals(video))
  assert.equal(calls.filter(call => call.method === 'POST' && call.url === '/video/v1/videos').length, 1)
  console.log('PASS image understanding, reference-image edit, first-frame video, actual video decode and exact-byte exports')

  await button('取帧理解').click()
  await button('用当前画面作理解图片').click()
  await field('发送内容').fill(frameQuestion)
  await button('移除理解图片 1').waitFor()
  await button('确认生成文本').click()
  await textResult(replies.frame)
  await page.getByRole('dialog', { name: '生成结果', exact: true }).getByRole('button', { name: '生成记录', exact: true }).click()
  await page.locator('.ai-row').filter({ has: page.locator('.ai-icon.video') }).first().click()
  await button('取帧续拍').click()
  await button('用当前画面作下一段首帧').click()
  await page.getByAltText('首帧', { exact: true }).waitFor()
  await button('AI 创作').click()
  await field('发送内容').fill('临时创作')
  await button('接口设置').click()
  const savedPresetRows = await presets()
  await field('已保存的模型配置').selectOption(savedPresetRows.find(row => row.name === names.responses).id)
  await button('使用所选配置').click()
  await page.waitForFunction(() => window.nest.ai.profiles().then(configs => configs.text.protocol === 'responses'))
  await button('完成').click()
  await field('发送内容').fill('识别这一张图片，并返回一句中文描述。')
  await field('添加理解图片').setInputFiles(box.path('sample.png'))
  await button('确认生成文本').click()
  await textResult(replies.responses)
  await useVisionPreset('anthropic', replies.anthropic)
  await useVisionPreset('gemini', replies.gemini)
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await page.screenshot({ path: 'test-results/creative-workflow.png' })
  console.log('PASS captured-frame understanding, captured next shot, preset switch and Responses/Anthropic/Gemini vision over TLS')

  const local = await page.evaluate(async () => {
    await window.nest.exportFile('json', '')
    const rows = await window.nest.ai.history(0)
    return JSON.stringify({ profiles: await window.nest.ai.profiles(), presets: await window.nest.ai.presets(),
      details: await Promise.all(rows.map(row => window.nest.ai.detail(row.id))), storage: localStorage })
  })
  const backup = await readFile(box.path('profile/export.json'), 'utf8')
  assert.ok(backup.includes(refinedAnswer))
  assert.ok(!backup.includes('promptnest.test') && !backup.includes('data:image') && !backup.includes('workflow_clip'))
  assert.ok(!local.includes('data:image') && !local.includes('encrypted'))
  for (const key of Object.values(keys)) assert.ok(!local.includes(key) && !backup.includes(key))
  const historyBeforeRestart = await history()
  assert.ok(historyBeforeRestart.length >= 10)
  assert.ok(historyBeforeRestart.every(row => row.state === 'done'))
  assert.deepEqual(faults, [])
  await close()
  const database = await readFile(box.path('profile/generation.sqlite'))
  for (const key of Object.values(keys)) assert.ok(!database.includes(key))
  await open()
  await button('AI 创作').click()
  assert.equal((await publicProfiles()).text.model, models.gemini)
  assert.deepEqual((await presets()).map(row => row.name).sort(), Object.values(names).sort())
  assert.equal((await history()).length, historyBeforeRestart.length)
  await chooseTextPreset('vision')
  assert.equal((await publicProfiles()).text.model, models.vision)
  assert.deepEqual(faults, [])
  console.log('PASS restart keeps model presets and completed jobs; visual bytes and encrypted credentials stay out of public data and library backups')

  // After a restart the source images must be selected again. If the user
  // abandons that process, even a partially reattached image must be cleared.
  const requestsBeforeRegressions = calls.filter(call => call.method === 'POST').length
  const restoredDetails = await page.evaluate(async () => {
    const rows = await window.nest.ai.history(0)
    return Promise.all(rows.map(row => window.nest.ai.detail(row.id)))
  })
  const historicalVisionIndex = restoredDetails.findIndex(row => row.kind === 'text' && row.text === firstAnswer && row.request.attachments?.length === 2)
  assert.ok(historicalVisionIndex >= 0, 'A persisted two-image text result must be available for the regression')
  await page.getByRole('dialog', { name: 'AI 创作', exact: true }).getByRole('button', { name: '生成记录', exact: true }).click()
  await page.locator('.ai-row').nth(historicalVisionIndex).click()
  await textResult(firstAnswer)
  await button('继续对话').click()
  await page.getByText(/历史请求有 2 张图片需要重新选择/).waitFor()
  assert.equal(await button('确认生成文本').isDisabled(), true)
  await field('添加理解图片').setInputFiles(box.path('sample.png'))
  await page.getByText(/历史请求有 1 张图片需要重新选择/).waitFor()
  assert.equal(await page.locator('.ai-vision-image').count(), 1)
  await button('以纯文字继续').click()
  await page.locator('.ai-vision-image').waitFor({ state: 'hidden' })
  assert.equal(await page.getByText(/历史请求有 \d+ 张图片需要重新选择/).count(), 0)
  assert.equal(await button('以纯文字继续').count(), 0)
  await field('追问内容').fill('请仅根据已有文字继续完善，不再发送图片。')
  assert.equal(await button('确认生成文本').isEnabled(), true)
  assert.equal(calls.filter(call => call.method === 'POST').length, requestsBeforeRegressions)
  console.log('PASS restarted visual conversation clears partially restored images when continuing as text only')

  await page.getByRole('dialog', { name: 'AI 创作', exact: true }).getByRole('button', { name: '关闭', exact: true }).click()
  const imagePresetIds = await page.evaluate(async input => {
    await window.nest.ai.savePreset({ kind: 'image', protocol: 'images', base: 'https://promptnest.test/image/v1',
      model: 'workflow-image', key: input.image, presetName: 'Images 尺寸回归' })
    await window.nest.ai.savePreset({ kind: 'image', protocol: 'agnesImage', base: 'https://apihub.agnes-ai.com/v1', site: 'com',
      model: 'agnes-image-2.5-flash', key: input.agnes, presetName: 'Agnes 尺寸回归' })
    const rows = await window.nest.ai.presets()
    return Object.fromEntries(rows.filter(row => row.kind === 'image').map(row => [row.protocol, row.id]))
  }, { image: keys.image, agnes: randomBytes(32).toString('hex') })
  await button('AI 创作').click()
  await button('图片').click()
  await field('切换模型配置').selectOption(imagePresetIds.images)
  await page.waitForFunction(() => document.querySelector('[aria-label="生成尺寸"]')?.tagName === 'INPUT')
  await field('生成尺寸').fill('1024x1024')
  await field('切换模型配置').selectOption(imagePresetIds.agnesImage)
  await page.waitForFunction(() => document.querySelector('[aria-label="生成尺寸"]')?.tagName === 'SELECT')
  assert.equal(await field('生成尺寸').inputValue(), '1K')
  await field('切换模型配置').selectOption(imagePresetIds.images)
  await page.waitForFunction(() => {
    const size = document.querySelector('[aria-label="生成尺寸"]')
    return size?.tagName === 'INPUT' && size.value === ''
  })
  assert.equal(await field('生成尺寸').inputValue(), '', 'The previous Images pixel size must not survive a switch through Agnes')
  await field('切换模型配置').selectOption(imagePresetIds.agnesImage)
  await page.waitForFunction(() => document.querySelector('[aria-label="生成尺寸"]')?.tagName === 'SELECT')
  await field('生成尺寸').selectOption('2K')
  await field('生成尺寸').selectOption('1K')
  await field('切换模型配置').selectOption(imagePresetIds.images)
  await page.waitForFunction(() => {
    const size = document.querySelector('[aria-label="生成尺寸"]')
    return size?.tagName === 'INPUT' && size.value === ''
  })
  assert.equal(await field('生成尺寸').inputValue(), '', 'An explicitly chosen Agnes size must clear when switching to Images')
  assert.equal(calls.filter(call => call.method === 'POST').length, requestsBeforeRegressions)
  assert.equal((await history()).length, historyBeforeRestart.length)
  assert.deepEqual(faults, [])
  console.log('PASS Images and Agnes image preset switches clear incompatible pixel/K sizes without generating a request')

  await button('文本').click()
  await field('发送内容').fill('核对窄窗口下多图理解与模型配置的完整布局。')
  await field('添加理解图片').setInputFiles([box.path('sample.png'), box.path('edited.png')])
  await button('移除理解图片 2').waitFor()
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await page.screenshot({ path: 'test-results/creative-workflow-compose-narrow.png' })
  await button('接口设置').click()
  await page.getByRole('dialog', { name: '模型接口', exact: true }).waitFor()
  await layout()
  await page.screenshot({ path: 'test-results/creative-workflow-settings-narrow.png' })
  await button('完成').click()
  assert.equal(calls.filter(call => call.method === 'POST').length, requestsBeforeRegressions)
  assert.deepEqual(faults, [])
  console.log('PASS 960x640 visual composer and named model settings fit without horizontal overflow or extra generation')

  // An explicitly cleared pool must stay cleared when a new key is entered
  // directly into either save action, without first adding it to the pool.
  const callsBeforeCredentialRegressions = calls.length
  await page.setViewportSize({ width: 1400, height: 875 })
  await button('图片').click()
  await field('切换模型配置').selectOption(imagePresetIds.agnesImage)
  await page.waitForFunction(id => window.nest.ai.profiles().then(configs => configs.image.presetId === id), imagePresetIds.agnesImage)
  const originalPool = (await publicProfiles()).image.credentialIds
  assert.ok(originalPool.length > 0, 'The Agnes regression must start with an existing credential pool')
  const credentialsBeforeReplacement = await page.evaluate(() => window.nest.ai.credentials())
  await button('接口设置').click()
  const pool = page.getByRole('group', { name: '轮换凭证池', exact: true })
  await pool.getByRole('checkbox', { checked: true }).first().waitFor()
  assert.equal(await pool.getByRole('checkbox', { checked: true }).count(), originalPool.length)
  while (await pool.getByRole('checkbox', { checked: true }).count()) {
    await pool.getByRole('checkbox', { checked: true }).first().uncheck()
  }
  const savedKey = randomBytes(32).toString('hex')
  const savedCredentialLabel = '图片接口全量替换凭证'
  await field('凭证名称').fill(savedCredentialLabel)
  await field('API 密钥').fill(savedKey)
  await button('保存图片接口').click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="API 密钥"]')?.value === '')
  const credentialsAfterSave = await page.evaluate(() => window.nest.ai.credentials())
  const savedCredential = credentialsAfterSave.find(item => item.label === savedCredentialLabel)
  assert.ok(savedCredential && savedCredential.site === 'com', 'Saving the image interface must create its new international-site credential')
  assert.equal(credentialsAfterSave.length, credentialsBeforeReplacement.length + 1)
  assert.ok(!credentialsBeforeReplacement.some(item => item.id === savedCredential.id))
  const savedProfile = (await publicProfiles()).image
  assert.deepEqual(savedProfile.credentialIds, [savedCredential.id], 'Saving an explicitly cleared image pool must not restore unchecked credentials')
  assert.equal(savedProfile.presetId, imagePresetIds.agnesImage)
  assert.deepEqual((await presets()).find(item => item.id === savedProfile.presetId).credentialIds, [savedCredential.id])
  assert.ok(originalPool.every(id => credentialsAfterSave.some(item => item.id === id)), 'Unchecked credentials must remain stored for other configurations')
  assert.equal(await pool.getByRole('checkbox', { checked: true }).count(), 1)
  assert.equal(await pool.getByRole('checkbox', { name: savedCredentialLabel, exact: true }).isChecked(), true)
  assert.equal(calls.length, callsBeforeCredentialRegressions)
  console.log('PASS saving the Agnes image interface with an explicitly empty pool keeps only the newly entered credential')

  await pool.getByRole('checkbox', { name: savedCredentialLabel, exact: true }).uncheck()
  assert.equal(await pool.getByRole('checkbox', { checked: true }).count(), 0)
  const presetKey = randomBytes(32).toString('hex')
  const presetCredentialLabel = '图片新配置全量替换凭证'
  const replacementPresetName = 'Agnes 空池新配置回归'
  await field('凭证名称').fill(presetCredentialLabel)
  await field('API 密钥').fill(presetKey)
  await field('模型配置名称').fill(replacementPresetName)
  await button('保存为新配置').click()
  await page.waitForFunction(name => window.nest.ai.presets().then(rows => rows.some(row => row.name === name)), replacementPresetName)
  await page.waitForFunction(() => document.querySelector('input[aria-label="API 密钥"]')?.value === '')
  const credentialsAfterPreset = await page.evaluate(() => window.nest.ai.credentials())
  const presetCredential = credentialsAfterPreset.find(item => item.label === presetCredentialLabel)
  assert.ok(presetCredential && presetCredential.site === 'com', 'Saving a new image configuration must create its own credential')
  assert.equal(credentialsAfterPreset.length, credentialsAfterSave.length + 1)
  assert.ok(!credentialsAfterSave.some(item => item.id === presetCredential.id))
  const replacementPreset = (await presets()).find(item => item.name === replacementPresetName)
  assert.ok(replacementPreset && replacementPreset.id !== savedProfile.presetId)
  assert.deepEqual(replacementPreset.credentialIds, [presetCredential.id], 'Saving a new configuration must not restore any unchecked credential')
  assert.deepEqual((await publicProfiles()).image.credentialIds, [presetCredential.id])
  assert.equal((await publicProfiles()).image.presetId, replacementPreset.id)
  assert.deepEqual((await presets()).find(item => item.id === savedProfile.presetId).credentialIds, [savedCredential.id], 'The previous configuration must keep its independently saved pool')
  assert.equal(await pool.getByRole('checkbox', { checked: true }).count(), 1)
  assert.equal(await pool.getByRole('checkbox', { name: presetCredentialLabel, exact: true }).isChecked(), true)

  await field('已保存的模型配置').selectOption(savedProfile.presetId)
  await button('使用所选配置').click()
  await page.waitForFunction(id => window.nest.ai.profiles().then(configs => configs.image.presetId === id), savedProfile.presetId)
  assert.deepEqual((await publicProfiles()).image.credentialIds, [savedCredential.id])
  await field('已保存的模型配置').selectOption(replacementPreset.id)
  await button('使用所选配置').click()
  await page.waitForFunction(id => window.nest.ai.profiles().then(configs => configs.image.presetId === id), replacementPreset.id)
  assert.deepEqual((await publicProfiles()).image.credentialIds, [presetCredential.id])
  await button('完成').click()
  assert.equal(calls.length, callsBeforeCredentialRegressions)
  assert.equal((await history()).length, historyBeforeRestart.length)
  const publicCredentialState = JSON.stringify({ profiles: await publicProfiles(), presets: await presets(), credentials: credentialsAfterPreset })
  assert.ok(!publicCredentialState.includes(savedKey) && !publicCredentialState.includes(presetKey) && !publicCredentialState.includes('encrypted'), 'Credential regressions must expose only public metadata')
  await close()
  await open()
  const restartedImageProfile = (await publicProfiles()).image
  assert.equal(restartedImageProfile.presetId, replacementPreset.id)
  assert.deepEqual(restartedImageProfile.credentialIds, [presetCredential.id])
  const restartedPresets = await presets()
  assert.deepEqual(restartedPresets.find(item => item.id === savedProfile.presetId).credentialIds, [savedCredential.id])
  assert.deepEqual(restartedPresets.find(item => item.id === replacementPreset.id).credentialIds, [presetCredential.id])
  await button('AI 创作').click()
  await button('图片').click()
  await button('接口设置').click()
  const restartedPool = page.getByRole('group', { name: '轮换凭证池', exact: true })
  await restartedPool.getByRole('checkbox', { name: presetCredentialLabel, exact: true }).waitFor()
  assert.equal(await restartedPool.getByRole('checkbox', { checked: true }).count(), 1)
  assert.equal(await restartedPool.getByRole('checkbox', { name: presetCredentialLabel, exact: true }).isChecked(), true)
  assert.equal(await field('API 密钥').inputValue(), '')
  await button('完成').click()
  // Material library integration: an explicit archive action preserves the
  // generated image bytes and the prompt that produced it.
  const beforeAssetCalls = calls.length
  await page.getByRole('dialog', { name: 'AI 创作', exact: true }).getByRole('button', { name: '生成记录', exact: true }).click()
  await page.locator('.ai-row').filter({ has: page.locator('.ai-icon.image') }).first().click()
  await button('存入素材库').waitFor()
  await button('存入素材库').click()
  await page.waitForFunction(() => window.nest.assets.list({}).then(rows => rows.some(row => row.origin === 'AI 生成')), null, { timeout: 15000 })
  const archivedRows = await page.evaluate(() => window.nest.assets.list({}))
  if (!archivedRows.length) await page.waitForTimeout(1500)
  const settledRows = await page.evaluate(() => window.nest.assets.list({}))
  const archivedAsset = settledRows.find(row => row.origin === 'AI 生成')
  assert.ok(archivedAsset, 'The generated image must be explicitly archived to the material library')
  assert.equal(archivedAsset.kind, 'image')
  assert.ok(archivedAsset.prompt.body.length > 0)
  assert.match(archivedAsset.prompt.title, /改图|台灯/)
  assert.equal(calls.length, beforeAssetCalls, 'Archiving a completed result must not call a model')
  await page.getByRole('dialog', { name: '生成结果', exact: true }).getByRole('button', { name: '关闭', exact: true }).click()

  // Version-to-asset links are explicit and keep historical text intact.
  await page.locator('button.nav-item[title="全部提示词"]').click()
  await page.locator('.entry-main').filter({ hasText: '文本结果' }).first().click()
  await button('编辑').click()
  await field('提示词正文').fill(refinedAnswer + ' 请保留柔和侧光。')
  await button('保存').click()
  await page.locator('.toast').filter({ hasText: '已保存提示词' }).waitFor()
  await page.locator('.tabs button').filter({ hasText: '版本历史' }).click()
  const firstVersion = page.locator('.versions article').first()
  await firstVersion.locator('.version-head').click()
  await firstVersion.getByRole('button', { name: '关联到素材', exact: true }).click()
  await page.locator('.asset-linker').getByRole('button').first().click()
  await page.locator('.toast').filter({ hasText: '已将提示词版本关联到素材' }).waitFor()
  const linked = await page.evaluate(() => window.nest.assets.list({ source: { type: 'prompt' } }))
  assert.ok(linked.length >= 1 && linked[0].source.versionId, 'The material must retain the exact prompt history version')
  assert.equal(linked[0].prompt.body, refinedAnswer)
  assert.equal(calls.length, beforeAssetCalls, 'Linking a version must not call a model')
  console.log('PASS generated results and historical prompt versions link to the local material library without model calls')
  assert.equal(calls.length, callsBeforeCredentialRegressions, 'Saving, switching and restarting must not issue any model request')
  assert.equal(calls.filter(call => call.method === 'POST').length, requestsBeforeRegressions)
  assert.equal((await history()).length, historyBeforeRestart.length)
  assert.deepEqual(faults, [])
  console.log('PASS a new Agnes image configuration keeps only its replacement credential across UI switches and restart without model requests')
  console.log('PASS complete in-app creative workflow; all model responses and media were synthetic local fixtures')
} catch (error) {
  if (page && session) await page.screenshot({ path: 'test-results/creative-workflow-failure.png' }).catch(() => {})
  if (faults.length) console.error('Local workflow fixture errors:', faults)
  throw error
} finally {
  await close()
  if (server?.listening) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  await box.clean()
}
