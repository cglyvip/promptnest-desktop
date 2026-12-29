import assert from 'node:assert/strict'
import { createServer } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { stageRuntime, createCertificate } from './tls-fixture.mjs'

const box = await sandbox()
const packaged = process.env.PROMPTNEST_PACKAGE
const archive = packaged ? resolve(dirname(packaged), 'resources/app.asar') : ''
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-' + randomUUID() : box.path('service.sock')
const keys = ['text', 'image', 'video', 'video-second'].map(() => randomBytes(32).toString('hex'))
const profiles = [['文本', 'chat', 'text'], ['图片', 'images', 'image'], ['视频', 'videos', 'video']]
const text = '深蓝的夜色中，一盏橙色台灯照亮木桌上的白瓷杯。竖构图，柔和的窗光。'
const calls = []
const faults = []
const agnesKeysUsed = []
let agnesTaskKey = ''
let rateLimitedTextOnce = false
const smoke = async (path, args) => {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=0x163653:s=180x320:d=1:r=25',
    '-vf', 'drawbox=x=40:y=130:w=100:h=90:color=0xe68038:t=fill', ...args, box.path(path)], { windowsHide: true })
  return readFile(box.path(path))
}
const server = createServer(await createCertificate(box))
let session, page
let finish = false
const button = name => page.getByRole('button', { name, exact: true })
const label = name => page.getByLabel(name, { exact: true })
const current = () => page.evaluate(() => window.nest.ai.history(0))
const open = async () => {
  session = await launch(box.path('profile'), true, {
    PROMPTNEST_TEST_FLASH: '1', PROMPTNEST_TEST_PIPE: socketPath, PROMPTNEST_TEST_CA: box.path('temporary.crt'), PROMPTNEST_TEST_ASAR: archive,
  })
  page = session.page
  if (archive) assert.equal(fileURLToPath(page.url()), join(archive, 'dist/index.html'))
  await page.setViewportSize({ width: 1400, height: 875 })
}
async function close() {
  if (!session) return
  await session.close()
  assert.deepEqual(session.errors, [])
  session = null
}
async function layout() {
  const widths = await page.locator('dialog[open],dialog[open] .modal-body,dialog[open] .modal-foot,.ai-params,.ai-footer,.ai-target,.ai-settings,.ai-tools').evaluateAll(els =>
    els.filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
      .map(el => [el.className, el.scrollWidth, el.clientWidth]))
  assert.deepEqual(widths, [])
}
async function settings(i, protocol, list = false) {
  const [name,, kind] = profiles[i]
  await page.getByRole('dialog', { name: '模型接口' }).getByRole('button', { name, exact: true }).click()
  await label('接口协议').selectOption(protocol)
  if (protocol === 'json') await label('提交路径').fill('/render/sequence')
  await label('API 基础地址').fill('https://promptnest.test/' + kind + '/v1')
  await label('API 密钥').fill(keys[i])
  if (list) {
    await button('读取模型').click()
    await page.getByText('读到 1 个模型', { exact: false }).waitFor()
  }
  await label('模型 ID').fill(kind + '-test')
  await button('保存' + name + '接口').click()
  await page.getByText(name + '接口已保存', { exact: false }).waitFor()
  assert.equal(await label('API 密钥').inputValue(), '')
  await layout()
}
try {
  if (archive) await stageRuntime(box, packaged, archive)
  const png = await smoke('sample.png', ['-frames:v', '1'])
  const video = await smoke('clip.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'])
  server.on('request', async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const { method, url, headers } = req
    const reply = obj => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(obj))
    }
    try {
      assert.ok(req.socket.encrypted && req.socket.servername === 'promptnest.test')
      if (url === '/v1/videos' || url.startsWith('/agnesapi?') || url === '/asset.mp4') {
        calls.push(method + ' ' + url)
        if (url === '/asset.mp4') {
          assert.ok(!headers.authorization)
          assert.equal(method, 'GET')
          res.writeHead(200, { 'Content-Type': 'video/mp4' })
          return res.end(video)
        }
        assert.ok(['Bearer ' + keys[2], 'Bearer ' + keys[3]].includes(headers.authorization), 'Agnes credential mismatch')
        if (method === 'GET') {
          assert.equal(headers.authorization, agnesTaskKey, 'Agnes task query must keep its submission key')
          assert.equal(url, '/agnesapi?video_id=video_42&model_name=agnes-video-2.5-flash')
          return reply({ id: 'task_7', status: finish ? 'completed' : 'in_progress', progress: finish ? 100 : 51,
            internal_status: 'pending', internal_progress: 0, url: 'https://203.0.113.9/asset.mp4' })
        }
        assert.equal(url, '/v1/videos')
        assert.equal(headers['content-type'], 'application/json')
        const fields = JSON.parse(body)
        agnesKeysUsed.push(headers.authorization)
        agnesTaskKey = headers.authorization
        assert.equal(fields.model, 'agnes-video-2.5-flash')
        assert.equal(fields.n, 1)
        assert.equal(fields.size, '720P')
        if (fields.mode === 'keyframe') {
          assert.equal(fields.last_frame, 'https://media.test/tail.png')
          assert.ok(!fields.first_frame && !fields.audios && !fields.images)
          return reply({ status: 'failed', video_id: 'video_tail', error: { message: 'private reason' } })
        }
        if (fields.mode === 'text') {
          assert.ok(!fields.first_frame && !fields.last_frame && !fields.images && !fields.audios)
          if (!rateLimitedTextOnce) {
            rateLimitedTextOnce = true
            res.writeHead(429, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ error: { message: 'limited' } }))
          }
          return reply({ status: 'queued', id: 'task_without_poll_id' })
        }
        assert.equal(fields.mode, 'reference')
        assert.deepEqual(fields.images, ['https://media.test/b.png', 'https://media.test/a.png?sig=sample'])
        assert.deepEqual(fields.audios, ['https://media.test/voice.wav'])
        assert.equal(fields.seconds, '8')
        assert.equal(fields.aspect_ratio, '9:16')
        assert.equal(fields.seed, 0)
        assert.ok(fields.prompt.includes('<Picture 1>') && fields.prompt.includes('<Audio 1>'))
        assert.ok(!fields.first_frame && !fields.last_frame)
        return reply({ id: 'task_7', task_id: 'task_7', video_id: 'video_42', status: 'queued', progress: 0 })
      }
      const index = profiles.findIndex(([, , kind]) => url.startsWith('/' + kind + '/v1/'))
      assert.ok(index >= 0 && headers.authorization === 'Bearer ' + keys[index], 'credential scope mismatch')
      const model = profiles[index][2] + '-test'
      calls.push(method + ' ' + url)
      if (url.endsWith('/models')) return reply({ data: [{ id: model }] })
      if (method === 'GET' && (url.endsWith('/job_a/content') || url === '/video/v1/render/sequence/job_c/content')) {
        res.writeHead(200, { 'Content-Type': 'video/mp4' })
        return res.end(video)
      }
      if (method === 'GET' && url.endsWith('/job_a')) return reply({ id: 'job_a', status: finish ? 'completed' : 'in_progress', progress: 40 })
      if (method === 'GET' && url.endsWith('/job_b')) return reply({ id: 'job_b', status: 'failed', error: { message: 'test failure' } })
      assert.equal(method, 'POST')
      if (headers['content-type'].startsWith('multipart/')) {
        const form = await new Response(body, { headers: { 'Content-Type': headers['content-type'] } }).formData()
        assert.equal(form.get('model'), model)
        const edit = url.endsWith('/images/edits')
        const frame = form.get(edit ? 'image' : 'input_reference')
        assert.equal(frame.type, 'image/png')
        assert.ok(frame.size > 100)
        if (!edit) {
          assert.equal(url, '/video/v1/videos')
          assert.equal(form.get('seconds'), '4')
          assert.equal(form.get('size'), '180x320')
          assert.ok(form.get('prompt').includes('杯子缓慢转动'))
          return reply({ id: 'job_a', status: 'queued', progress: 0 })
        }
        return reply({ data: [{ b64_json: png.toString('base64') }] })
      }
      const data = JSON.parse(body)
      assert.equal(data.model, model)
      if (url === '/text/v1/chat/completions') {
        assert.deepEqual(data.messages.map(m => m.role), ['system', 'user'])
        assert.ok(data.messages[1].content.includes('绘制一盏台灯') && data.messages[1].content.includes('项目成员'))
        return reply({ choices: [{ message: { content: text } }] })
      }
      if (url === '/text/v1/responses') {
        assert.deepEqual(data.input, [{ role: 'user', content: '写一个开场镜头' }])
        assert.equal(data.store, false)
        return reply({ status: 'completed', output: [{ content: [{ type: 'output_text', text: '灯光逐渐变亮。' }] }] })
      }
      if (url === '/image/v1/images/generations') {
        assert.equal(data.prompt, text)
        assert.equal(data.n, 1)
        return reply({ data: [{ b64_json: png.toString('base64') }] })
      }
      if (url === '/video/v1/contents/generations/tasks') {
        assert.deepEqual(data.content.slice(1).map(i => i.role), ['first_frame', 'last_frame'])
        assert.ok(data.content.slice(1).every(i => i.image_url.url.startsWith('data:image/png;base64,')))
        return reply({ id: 'job_b' })
      }
      if (url === '/video/v1/render/sequence') {
        assert.equal(data.prompt, '灯光逐渐变亮。')
        assert.equal(data.duration, 6)
        assert.equal(data.ratio, '3:2')
        assert.ok(data.image.startsWith('data:image/png;base64,') && data.last_frame.startsWith('data:image/png;base64,'))
        assert.ok(data.image !== data.last_frame)
        return reply({ data: { task_id: 'job_c', status: 'completed' } })
      }
      throw new Error('Unexpected AI route ' + url)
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
  await page.screenshot({ path: 'test-results/models-settings.png' })
  await page.getByRole('dialog', { name: '模型接口' }).getByRole('button', { name: '视频', exact: true }).click()
  assert.equal(await label('接口协议').inputValue(), 'agnes')
  assert.equal(await label('模型 ID').inputValue(), 'agnes-video-2.5-flash')
  assert.equal(await label('API 基础地址').inputValue(), 'https://apihub.agnes-ai.com/v1')
  assert.ok(!await label('模型 ID').isEditable() && !await label('API 基础地址').isEditable())
  await page.screenshot({ path: 'test-results/flash-settings.png' })
  for (const [i, [,protocol]] of profiles.entries()) await settings(i, protocol, i === 0)
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await label('模型 ID').fill('unfinished')
  await page.keyboard.press('Escape')
  await button('放弃更改').waitFor()
  await page.keyboard.press('Escape')
  await button('放弃更改').waitFor({ state: 'hidden' })
  assert.equal(await label('模型 ID').inputValue(), 'unfinished')
  await button('完成').click()
  await button('放弃更改').click()
  await button('取消').click()
  assert.deepEqual(calls, ['GET /text/v1/models'])
  console.log('PASS independent interface settings and read-only model listing')
  await page.locator('button.nav-item[title="文本对话"]').click()
  await button('运行提示词').click()
  await label('User 消息 2').waitFor()
  const input = await label('User 消息 2').inputValue()
  const message = input.replace('{{原文}}', '绘制一盏台灯')
  await label('User 消息 2').fill(message)
  await button('图片').click()
  await label('生成尺寸').fill('1024x1536')
  await button('视频').click()
  await button('图片').click()
  assert.equal(await label('生成尺寸').inputValue(), '1024x1536')
  await button('文本').click()
  assert.equal(await label('User 消息 2').inputValue(), message)
  console.log('PASS nested Esc keeps unsaved input, switching tabs preserves roles, text and dimensions')
  await layout()
  await button('确认生成文本').click()
  await page.locator('.ai-answer').waitFor()
  assert.equal(await page.locator('.ai-answer').innerText(), text)
  await button('存入提示词库').click()
  await button('已存入提示词库').waitFor()
  await button('用作生图词').click()
  assert.equal(await label('发送内容').inputValue(), text)
  await button('确认生成图片').click()
  await button('导出 PNG').click()
  await page.locator('.toast').filter({ hasText: '已导出原文件' }).waitFor()
  assert.ok((await readFile(box.path('profile/export.png'))).equals(png))
  await button('设为首帧并进入视频').click()
  await page.getByAltText('首帧', { exact: true }).waitFor()
  await label('主要动作').fill('杯子缓慢转动')
  await label('时长（秒）').fill('4')
  await button('生成视频').click()
  await page.getByAltText('待发送首帧').waitFor()
  await label('生成尺寸').fill('180x320')
  await layout()
  await page.setViewportSize({ width: 1400, height: 875 })
  await page.screenshot({ path: 'test-results/models-create.png' })
  await button('确认生成视频').click()
  await page.getByText('正在查询原任务').waitFor()
  await button('停止等待').click()
  await button('继续查询').waitFor()
  assert.equal((await current())[0].state, 'paused')
  console.log('PASS interpolated chat, local archive, image, PNG export, video form and pause')
  await close()
  const disk = await readFile(box.path('profile/generation.sqlite'))
  for (const key of keys) assert.ok(!disk.includes(key))
  await open()
  await button('AI 创作').click()
  await label('发送内容').fill('保留正在编辑的文字')
  await button('生成记录').click()
  await page.locator('.ai-row').first().click()
  await button('接口设置').click()
  assert.equal(await label('接口协议').inputValue(), 'videos')
  await button('完成').click()
  await button('生成记录').click()
  await button('返回创作').click()
  await button('确认生成文本').waitFor()
  assert.equal(await label('发送内容').inputValue(), '保留正在编辑的文字')
  await button('生成记录').click()
  await page.locator('.ai-row').first().click()
  finish = true
  await button('继续查询').click()
  await button('导出 MP4').click()
  await page.locator('.toast').filter({ hasText: '已导出原文件' }).waitFor()
  assert.ok((await readFile(box.path('profile/export.mp4'))).equals(video))
  assert.equal(calls.filter(c => c === 'POST /video/v1/videos').length, 1)
  await button('取帧续拍').click()
  await button('用当前画面作下一段首帧').click()
  await page.getByAltText('首帧', { exact: true }).waitFor()
  await button('目标尾帧生图词').click()
  await button('生成尾帧').click()
  await page.getByAltText('待发送参考图').waitFor()
  await button('确认生成图片').click()
  await button('设为尾帧').click()
  await page.getByAltText('尾帧', { exact: true }).waitFor()
  // Target-image mode intentionally omits the existing tail frame from
  // uploads. Replacing that local frame must still require confirmation.
  await button('目标尾帧生图词').click()
  await button('生成尾帧').click()
  await page.getByRole('dialog', { name: 'AI 创作' }).getByRole('button', { name: '生成记录' }).click()
  await page.locator('.ai-row').first().click()
  await button('设为尾帧').click()
  await button('确认替换').waitFor()
  await page.keyboard.press('Escape')
  await button('设为尾帧').waitFor()
  await page.getByRole('dialog', { name: '生成结果' }).getByRole('button', { name: '关闭', exact: true }).click()
  await button('续拍视频词').click()
  await page.getByAltText('尾帧', { exact: true }).waitFor()
  console.log('PASS paused-task settings do not change drafts, existing tail frame protected in target-image mode')
  await button('生成视频').click()
  await page.getByText(/所选协议仅支持首帧/).waitFor()
  assert.equal(await button('确认生成视频').isDisabled(), true)
  await button('接口设置').click()
  await settings(2, 'ark')
  await button('完成').click()
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await button('确认生成视频').click()
  await page.getByText(/视频任务失败/).waitFor({ timeout: 11000 })
  assert.equal((await current())[0].state, 'failed')
  await button('删除记录').click()
  await button('确认删除').click()
  await page.locator('.ai-row').first().waitFor()
  assert.equal((await current()).length, 4)
  await page.setViewportSize({ width: 1400, height: 875 })
  await page.screenshot({ path: 'test-results/models-history.png' })
  const local = await page.evaluate(async () => {
    await window.nest.exportFile('json', '')
    return JSON.stringify([await window.nest.ai.profiles(), await window.nest.read(), localStorage])
  })
  const backup = await readFile(box.path('profile/export.json'), 'utf8')
  for (const key of keys) assert.ok(!local.includes(key) && !backup.includes(key))
  assert.ok(backup.includes(text) && !backup.includes('promptnest.test') && !backup.includes('job_a') && !backup.includes('data:image'))
  assert.deepEqual(faults, [])
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 5)
  console.log('PASS restart, original task polling, MP4 bytes, captured next shot, image edits, dual frames, failure, deletion and backup isolation')
  await page.getByRole('dialog', { name: '生成记录' }).getByRole('button', { name: '关闭', exact: true }).click()
  await button('AI 创作').click()
  await button('接口设置').click()
  await settings(0, 'responses')
  await settings(2, 'json')
  await button('完成').click()
  await label('发送内容').fill('写一个开场镜头')
  await button('确认生成文本').click()
  await button('用作视频词').click()
  await label('生成秒数').fill('6')
  await label('生成画幅').selectOption('3:2')
  await label('添加首帧').setInputFiles(box.path('sample.png'))
  await page.getByAltText('待发送首帧').waitFor()
  await label('添加尾帧').setInputFiles(resolve('src/mark.png'))
  await page.getByAltText('待发送尾帧').waitFor()
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await page.locator('.ai-billing').filter({ hasText: '上传首帧和尾帧' }).waitFor()
  await button('确认生成视频').click()
  await button('导出 MP4').waitFor()
  const completed = (await current())[0]
  assert.equal(completed.remote, 'job_c')
  assert.equal(completed.state, 'done')
  const result = await page.evaluate(async id => Array.from((await window.nest.ai.asset(id)).bytes), completed.id)
  assert.ok(Buffer.from(result).equals(video))
  await page.locator('.ai-receipt summary').click()
  await button('载入文字和参数重新编辑').click()
  assert.equal(await label('发送内容').inputValue(), '灯光逐渐变亮。')
  assert.equal(await label('生成秒数').inputValue(), '6')
  assert.equal(await label('生成画幅').inputValue(), '3:2')
  assert.equal(await label('发送首帧').isChecked(), false)
  assert.equal(await label('发送尾帧').isChecked(), false)
  await page.getByText(/原请求含图片/).waitFor()
  assert.deepEqual(calls.slice(-3), ['POST /text/v1/responses', 'POST /video/v1/render/sequence', 'GET /video/v1/render/sequence/job_c/content'])
  assert.deepEqual(faults, [])
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 7)
  console.log('PASS Responses to custom JSON video, both PNGs, content bytes and safe history re-edit')
  finish = false
  await button('接口设置').click()
  await label('接口协议').selectOption('agnes')
  await label('API 密钥').fill(keys[2])
  await button('添加到轮换池').click()
  await label('API 密钥').fill(keys[3])
  await button('添加到轮换池').click()
  await button('保存视频接口').click()
  await page.getByText(/视频接口已保存/).waitFor()
  await button('完成').click()
  assert.ok(await button('确认生成视频').isDisabled())
  await page.getByText(/不支持此画幅/).waitFor()
  await label('生成画幅').selectOption('9:16')
  await label('生成秒数').fill('13')
  assert.ok(await button('确认生成视频').isDisabled())
  await label('生成秒数').fill('8')
  await label('随机种子').fill('0')
  await button('首尾帧').click()
  await label('选择本机首帧').setInputFiles(box.path('sample.png'))
  await page.getByAltText('首帧预览').waitFor()
  await button('核对临时中转').click()
  await page.getByText(/没有找到匹配的本机中转/).waitFor()
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 7)
  await page.getByRole('dialog', { name: 'AI 创作' }).getByRole('button', { name: '移除首帧' }).click()
  await label('尾帧素材地址').fill('https://media.test/tail.png')
  await button('图片 / 音频参考').click()
  await button('添加图片').click()
  await label('图片 1素材地址').fill('https://media.test/a.png?sig=sample')
  await button('添加图片').click()
  await label('图片 2素材地址').fill('https://media.test/b.png')
  await button('上移图片 2').click()
  await button('添加音频').click()
  await label('音频 1素材地址').fill('https://media.test/voice.wav')
  await label('发送内容').fill('镜头缓慢推进，人物自然说话，保持柔和的侧光。')
  await button('<Picture 1>').click()
  await button('<Audio 1>').click()
  await layout()
  await page.setViewportSize({ width: 1400, height: 875 })
  await page.locator('.ai-billing').filter({ hasText: 'USD 0.200' }).waitFor()
  await page.locator('.flash-fields').scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'test-results/flash-create.png' })
  await button('确认生成视频').click()
  await page.getByText('51%').waitFor({ timeout: 8000 })
  await button('停止等待').click()
  await button('继续查询').waitFor()
  await close()
  const db = await readFile(box.path('profile/generation.sqlite'))
  assert.ok(!db.includes('media.test') && !db.includes(keys[2]))
  await open()
  await button('AI 创作').click()
  await button('生成记录').click()
  await page.locator('.ai-row').first().click()
  finish = true
  await button('继续查询').click()
  await button('导出 MP4').waitFor({ timeout: 8000 })
  await page.waitForFunction(() => document.querySelector('video.ai-view')?.videoWidth > 0, null, { timeout: 5000 })
  assert.equal(await page.locator('video').evaluate(el => el.videoHeight), 320)
  await button('导出 MP4').click()
  await page.locator('.toast').filter({ hasText: '已导出原文件' }).waitFor()
  assert.ok((await readFile(box.path('profile/export.mp4'))).equals(video))
  assert.equal(calls.filter(c => c === 'POST /v1/videos').length, 1)
  assert.equal(calls.filter(c => c === 'GET /asset.mp4').length, 1)
  await page.locator('.ai-receipt summary').click()
  await button('载入文字和参数重新编辑').click()
  assert.equal(await label('随机种子').inputValue(), '0')
  assert.equal(await label('生成画幅').inputValue(), '9:16')
  assert.ok(await button('确认生成视频').isDisabled())
  await label('发送内容').fill('灯光逐渐变亮。')
  await button('首尾帧').click()
  await label('尾帧素材地址').fill('https://media.test/tail.png')
  await button('确认生成视频').click()
  await page.getByText(/视频任务失败/).waitFor()
  await button('继续创作').click()
  await button('文生视频').click()
  await button('确认生成视频').click()
  await page.getByText('结果待核实', { exact: true }).waitFor()
  assert.equal(calls.filter(c => c.startsWith('POST')).length, 11)
  assert.deepEqual(agnesKeysUsed, ['Bearer ' + keys[2], 'Bearer ' + keys[3], 'Bearer ' + keys[2], 'Bearer ' + keys[3]])
  assert.deepEqual(faults, [])
  console.log('PASS Agnes Flash defaults, validation, isolated relay, reference order, progress, GET-only resume, MP4, last-only failure and missing video_id')
  console.log('PASS ' + (archive ? 'packaged archive' : 'development') + ' with isolated TLS, no billable calls')
} catch (cause) {
  if (page && !page.isClosed()) {
    console.log(await page.locator('dialog .error,.ai-badge').allTextContents())
    console.log(calls, faults)
    await page.screenshot({ path: 'test-results/models-failure.png' })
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
