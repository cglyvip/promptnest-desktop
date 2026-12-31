import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { extractWindowsBuild } from './windows-package.mjs'
import { canRefine, fromLibrary } from '../src/shot.mjs'
import { createReplica, exchangeRequest, finishExchange, getDocument, stageDocuments, startExchange } from '../src/replica.mjs'

const box = await sandbox()
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceImage = resolve(root, 'src/mark.png')
const legacy020 = resolve(root, 'release/PromptNest-Portable-0.2.0-x64.exe')
const legacy042 = resolve(root, 'release/PromptNest-Portable-0.4.2-x64.exe')
const legacy050 = resolve(root, 'release/PromptNest-Portable-0.5.0-x64.exe')
const current = process.env.PROMPTNEST_PACKAGE
const profile = box.path('existing')
let app
const button = name => app.page.getByRole('button', { name, exact: true })
const field = name => app.page.getByLabel(name, { exact: true })
const action = '抬眼看向站台入口，手臂不动'
const title = '旧版样片 · 第1段 · 图生视频'
async function reopen(executable, directory = profile) {
  if (app) {
    assert.deepEqual(app.errors, [])
    await app.close()
    app = null
  }
  if (executable) process.env.PROMPTNEST_PACKAGE = executable
  else delete process.env.PROMPTNEST_PACKAGE
  app = await launch(directory)
}

try {
  let original, upgraded
  if (existsSync(legacy020)) {
  await reopen(extractWindowsBuild('Portable', '0.2.0', box.path('previous')))
  await button('影像工作台').click()
  await field('镜头名称').fill('旧版样片')
  await button('进入图生视频').click()
  await field('首帧图片').setInputFiles(sourceImage)
  await app.page.getByAltText('首帧', { exact: true }).waitFor()
  await field('主要动作').fill(action)
  await app.page.locator('.budget summary').click()
  await field('每段视频用量').fill('51749')
  await button('存入提示词库').click()
  await button('查看已存版本').click()
  await app.page.getByRole('heading', { name: title, exact: true }).waitFor()
  original = await app.page.evaluate(async name => (await window.nest.read()).documents.find(doc => doc.title === name), title)
  assert.equal(original.studio, undefined)

  await reopen(current)
  await app.page.getByRole('heading', { name: title, exact: true }).waitFor()
  await button('精修').click()
  assert.equal(await field('切换镜头草稿').locator('option').count(), 1)
  assert.equal(await field('主要动作').inputValue(), action)
  assert.equal(await field('每段视频用量').inputValue(), '51749')
  await app.page.getByAltText('首帧', { exact: true }).waitFor()
  assert.equal(await field('保留镜头设定').isChecked(), true)
  await button('更新到提示词库').click()
  await app.page.locator('.toast').filter({ hasText: '影像创作' }).waitFor()
  await button('查看已存版本').click()
  await app.page.locator('.shot-settings summary').waitFor()
  upgraded = await app.page.evaluate(async name => (await window.nest.read()).documents.find(doc => doc.title === name), title)
  assert.ok(canRefine(upgraded))
  assert.equal(upgraded.id, original.id)
  assert.equal(upgraded.content, original.content)
  assert.equal(upgraded.history[0].content.studio, undefined)
  assert.equal(upgraded.history[0].content.content, original.content)
  assert.doesNotMatch(JSON.stringify(upgraded), /51749|mark\.png/)

  await reopen(current)
  await button('精修').click()
  assert.equal(await field('主要动作').inputValue(), action)
  await app.page.getByAltText('首帧', { exact: true }).waitFor()
  assert.deepEqual(app.errors, [])
  console.log('PASS real 0.2.0 -> current: unchanged SQLite id, local frame, budget, original text and history, structured editing after restart')
  } else {
    console.log('SKIP real 0.2.0 -> current: historical 0.2.0 package is not present in this checkout')
  }

  // Exercise the actual 0.1.0 server distribution, independent of current source.
  if (original && upgraded) {
    const oldServer = box.path('server')
    await mkdir(oldServer)
    execFileSync('tar.exe', ['-xf', resolve(root, 'release/PromptNest-SyncServer-0.1.0.zip'), '-C', oldServer], { windowsHide: true })
    const { openService } = await import(pathToFileURL(resolve(oldServer, 'server/service.mjs')))
    const service = openService(':memory:')
    try {
      const push = startExchange(stageDocuments(createReplica(), [upgraded]))
      const response = service.exchange(exchangeRequest(push))
      assert.equal(response.acknowledgements[0].id, original.id)
      const pull = startExchange(createReplica())
      const received = getDocument(finishExchange(pull, service.exchange(exchangeRequest(pull))), original.id)
      assert.deepEqual(received, upgraded)
      assert.equal(fromLibrary(received).action, action)
      console.log('PASS released sync server 0.1.0 round-trip with structured fields and older history')
    } finally { service.close() }
  } else console.log('SKIP released sync server 0.1.0 round-trip: no legacy document fixture is available')

  // Check the most recent pre-model release independently of the legacy
  // upgrade. Opening or configuring AI must leave the old library untouched.
  const prior = box.path('pre-models')
  const aiStore = resolve(prior, 'generation.sqlite')
  if (existsSync(legacy042)) {
  await reopen(extractWindowsBuild('Portable', '0.4.2', box.path('v042')), prior)
  await button('影像工作台').click()
  await button('进入图生视频').click()
  await field('首帧图片').setInputFiles(sourceImage)
  await app.page.getByAltText('首帧', { exact: true }).waitFor()
  await field('主要动作').fill(action)
  await button('存入提示词库').click()
  await button('查看已存版本').waitFor()
  await field('主要动作').fill('仅保留在旧版草稿中的动作')
  const snapshot = () => app.page.evaluate(async () => {
    const { documents, status } = await window.nest.read()
    return { documents, pending: status.pending, draft: localStorage.getItem('promptnest-studio-v1') }
  })
  const before = await snapshot()
  assert.equal(before.pending, 1)
  assert.ok(before.documents.some(doc => doc.studio?.action === action))
  assert.ok(before.draft.includes('仅保留在旧版草稿中的动作'))
  await reopen(current, prior)
  assert.equal(existsSync(aiStore), false)
  assert.deepEqual(await snapshot(), before)
  await button('AI 创作').click()
  await button('接口设置').click()
  await field('API 基础地址').fill('http://127.0.0.1:8888/v1')
  await field('本机服务无需密钥').check()
  await field('模型 ID').fill('local-example')
  await button('保存文本接口').click()
  await app.page.getByText(/文本接口已保存/).waitFor()
  assert.equal(existsSync(aiStore), true)
  await reopen(current, prior)
  assert.deepEqual(await snapshot(), before)
  assert.equal(await app.page.evaluate(async () => (await window.nest.ai.profiles()).text.model), 'local-example')
  await button('影像工作台').click()
  assert.equal(await field('主要动作').inputValue(), '仅保留在旧版草稿中的动作')
  await app.page.getByAltText('首帧', { exact: true }).waitFor()
  assert.deepEqual(app.errors, [])
  console.log('PASS real 0.4.2 -> current: model settings persist separately, pending edit, local draft and frame intact')
  } else console.log('SKIP real 0.4.2 -> current: historical 0.4.2 package is not present in this checkout')

  const v050 = box.path('custom-video')
  if (existsSync(legacy050)) {
  await reopen(extractWindowsBuild('Portable', '0.5.0', box.path('v050')), v050)
  const previous = await app.page.evaluate(async () => window.nest.ai.save({
    kind: 'video', protocol: 'json', base: 'http://127.0.0.1:8123/v1', anonymous: true, model: 'legacy', path: '/render',
  }))
  const library = await snapshot()
  await reopen(current, v050)
  assert.deepEqual(await snapshot(), library)
  assert.deepEqual(await app.page.evaluate(() => window.nest.ai.profiles()), previous)
  await button('AI 创作').click()
  await button('视频').click()
  await button('接口设置').click()
  assert.equal(await field('接口协议').inputValue(), 'json')
  assert.equal(await field('提交路径').inputValue(), '/render')
  await field('接口协议').selectOption('agnes')
  assert.equal(await field('模型 ID').inputValue(), 'agnes-video-2.5-flash')
  assert.deepEqual(await app.page.evaluate(() => window.nest.ai.profiles()), previous)
  console.log('PASS real 0.5.0 -> current: custom video preset and path unchanged until explicit save')
  } else console.log('SKIP real 0.5.0 -> current: historical 0.5.0 package is not present in this checkout')
} finally {
  await app?.close()
  await box.clean()
}
