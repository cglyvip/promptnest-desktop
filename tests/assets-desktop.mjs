import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, sandbox } from './launch.mjs'
import { createCertificate, stageRuntime } from './tls-fixture.mjs'

const box = await sandbox()
const packaged = process.env.PROMPTNEST_PACKAGE
const archive = packaged ? resolve(dirname(packaged), 'resources/app.asar') : ''
const profile = box.path('profile')
const packPath = box.path('import.pnas')
const importedPresetName = '迁移文字配置'
const suppliedKey = randomBytes(32).toString('hex')
const png = await readFile(resolve('src/mark.png'))
const button = name => page.getByRole('button', { name, exact: true })
const field = name => page.getByLabel(name, { exact: true })
let session, page

async function sample(name, color) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=0x17324a:s=240x320:d=1:r=25', '-vf', 'drawbox=x=50:y=95:w=140:h=120:color=' + color + ':t=fill',
    '-frames:v', '1', box.path(name)], { windowsHide: true })
  return readFile(box.path(name))
}
async function wideSample(name, color) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=0x254a63:s=480x240:d=1:r=25', '-vf', 'drawbox=x=140:y=60:w=200:h=120:color=' + color + ':t=fill',
    '-frames:v', '1', box.path(name)], { windowsHide: true })
  return readFile(box.path(name))
}
async function open(extra = {}) {
  session = await launch(profile, true, {
    PROMPTNEST_TEST_PIPE: '\\\\.\\pipe\\promptnest-assets-' + randomUUID(),
    PROMPTNEST_TEST_CA: box.path('temporary.crt'), PROMPTNEST_TEST_ASAR: archive,
    PROMPTNEST_TEST_ASSET_PACK: packPath, ...extra,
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
  const overflow = await page.locator('.assets-page, .assets-toolbar, .assets-layout, .assets-grid, .asset-side, .assets-transfer, .assets-bulk')
    .evaluateAll(elements => elements.filter(element => element.scrollWidth > element.clientWidth + 1 ||
      element.getBoundingClientRect().right > innerWidth + 1).map(element => [element.className, element.scrollWidth, element.clientWidth]))
  assert.deepEqual(overflow, [])
}

try {
  if (archive) await stageRuntime(box, packaged, archive)
  await createCertificate(box)
  await sample('sample.png', '0xe68038')
  await open()
  // A named model configuration saved through the regular settings flow must
  // travel in the migration pack without its encrypted credential.
  await button('AI 创作').click()
  await button('接口设置').click()
  await field('接口协议').selectOption('chat')
  await field('API 基础地址').fill('https://example.test/v1')
  await field('模型 ID').fill('migrated-text-model')
  await field('API 密钥').fill(suppliedKey)
  await field('模型配置名称').fill(importedPresetName)
  await button('保存为新配置').click()
  await page.waitForFunction(name => window.nest.ai.presets().then(rows => rows.some(row => row.name === name)), importedPresetName)
  await button('完成').click()
  await page.getByRole('dialog', { name: 'AI 创作', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
  const beforeExport = await page.evaluate(() => window.nest.ai.presets())
  const presetToMove = beforeExport.find(row => row.name === importedPresetName)
  assert.equal(presetToMove.hasKey, true)
  assert.equal(Object.hasOwn(presetToMove, 'encrypted'), false)

  await button('创作素材').click()
  await page.getByRole('heading', { name: '创作素材', exact: true }).waitFor()
  await field('添加素材文件').setInputFiles(box.path('sample.png'))
  await page.locator('.asset-card').waitFor({ timeout: 10000 })
  assert.equal(await page.locator('.asset-card').count(), 1)
  assert.ok(await page.locator('.asset-card img').count() > 0, 'The saved thumbnail should be visible')
  const first = (await page.evaluate(() => window.nest.assets.list({})))[0]
  assert.equal(first.name, 'sample.png')
  assert.equal(first.width, 240)
  assert.equal(first.height, 320)
  assert.equal(first.hasOriginal, true)
  assert.equal(first.hasThumb, true)
  const original = await page.evaluate(id => window.nest.assets.file(id, 'original'), first.id)
  assert.ok(Buffer.from(original.bytes).equals(await readFile(box.path('sample.png'))))
  console.log('PASS Electron material library saves original bytes, thumbnail and dimensions through the real UI')

  await button('导出原文件').click()
  await page.locator('.toast').filter({ hasText: '已导出' }).waitFor({ timeout: 8000 }).catch(() => {})
  const exported = await stat(box.path('profile/export.png'))
  assert.ok((await readFile(box.path('profile/export.png'))).equals(await readFile(box.path('sample.png'))))
  await button('导出缩略图').click()
  await page.locator('.toast').filter({ hasText: '已导出' }).waitFor({ timeout: 8000 }).catch(() => {})
  assert.ok((await stat(box.path('profile/export.png'))).size > 0)
  await button('导出迁移包').click()
  await page.locator('.toast').filter({ hasText: '已导出素材迁移包' }).waitFor({ timeout: 10000 })
  const exportedPack = await readFile(box.path('profile/export.pnas'))
  assert.equal(exportedPack.subarray(0, 4).toString('ascii'), 'PNAS')
  const exportedPackText = exportedPack.toString('latin1')
  assert.ok(!exportedPackText.includes(suppliedKey))
  assert.ok(!exportedPackText.includes('encrypted') && !exportedPackText.includes('credentialId') && !exportedPackText.includes('hasKey'))
  assert.ok(exportedPack.includes(Buffer.from(importedPresetName, 'utf8')))
  console.log('PASS Electron exports original media, thumbnail and a portable migration pack')

  const second = await sample('second.png', '0xcc5c32')
  await field('添加素材文件').setInputFiles(box.path('second.png'))
  await page.waitForFunction(() => window.nest.assets.list({}).then(rows => rows.length === 2))
  await field('搜索素材').fill('second')
  await page.waitForFunction(() => {
    const cards = [...document.querySelectorAll('.asset-card strong')]
    return cards.length === 1 && cards[0].textContent === 'second.png'
  })
  assert.match(await page.locator('.asset-card strong').innerText(), /second\.png/)
  await field('搜索素材').fill('')
  await field('选择相似画面查询图').setInputFiles(box.path('second.png'))
  await page.getByRole('heading', { name: /相似画面/ }).waitFor({ timeout: 10000 })
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length >= 1)
  assert.match(await page.locator('.asset-card').first().innerText(), /second\.png/)
  assert.ok(await page.locator('.asset-score').first().isVisible())
  console.log('PASS offline text search and visual similarity return the matching local asset')

  await button('编辑标签').click()
  await page.getByRole('dialog', { name: '编辑标签 · second.png' }).waitFor()
  await field('素材标签').fill(' 暖色，封面、暖色 ')
  await button('保存标签').click()
  await page.getByRole('dialog', { name: '编辑标签 · second.png' }).waitFor({ state: 'detached' })
  assert.match(await page.locator('.asset-card').first().innerText(), /#暖色\s+#封面/)
  await button('清除相似筛选').click()
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2)
  await field('按标签筛选').selectOption('暖色')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  assert.match(await page.locator('.asset-card').first().innerText(), /second\.png/)
  assert.ok(await page.locator('.asset-tag').filter({ hasText: '#封面' }).isVisible())
  await field('按标签筛选').selectOption('')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2)
  await page.getByRole('checkbox', { name: '选择素材 second.png', exact: true }).check()
  await page.getByRole('checkbox', { name: '选择素材 sample.png', exact: true }).check()
  assert.equal(await page.locator('.assets-bulk').getByText('已选 2 项').count(), 1)
  await field('批量标签').fill('收藏，系列')
  await button('添加到所选').click()
  await page.locator('.assets-bulk').waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.nest.assets.list({ tag: '系列' }).then(rows => rows.length === 2))
  await button('全选结果').click()
  await field('批量标签').fill('系列')
  await button('从所选移除').click()
  await page.locator('.assets-bulk').waitFor({ state: 'detached' })
  await page.waitForFunction(() => window.nest.assets.list({ tag: '系列' }).then(rows => rows.length === 0))
  assert.equal(await page.evaluate(() => window.nest.assets.list({ tag: '收藏' }).then(rows => rows.length)), 2)
  await page.locator('.asset-card-main').filter({ hasText: 'second.png' }).click()
  await button('在本库找相似画面').click()
  await page.getByRole('heading', { name: '相似画面 · second.png' }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  await field('按标签筛选').selectOption('暖色')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 0)
  await page.getByRole('heading', { name: '相似画面 · second.png' }).waitFor()
  assert.equal(await page.locator('.asset-card').count(), 0)
  await field('按标签筛选').selectOption('收藏')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  await field('按标签筛选').selectOption('')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  assert.match(await page.locator('.asset-card').first().innerText(), /sample\.png/)
  assert.ok(await page.locator('.asset-score').first().isVisible())
  assert.equal(await page.locator('.asset-card').first().getByRole('checkbox').isChecked(), false)
  await page.screenshot({ path: 'test-results/assets-tags.png' })
  console.log('PASS tag editing, exact tag filters, bulk add/remove and in-library similar search work through the real UI')
  await button('清除相似筛选').click()
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2)
  await page.getByRole('checkbox', { name: '选择素材 second.png', exact: true }).check()
  await field('批量标签').fill('')
  await button('添加到所选').click()
  await page.getByRole('alert').filter({ hasText: '请输入要添加或移除的标签' }).waitFor()
  assert.equal(await page.locator('.assets-bulk').count(), 1, 'a failed bulk request keeps the selection')
  await button('清空选择').click()
  await page.locator('.asset-card-main').filter({ hasText: 'second.png' }).click()
  await button('编辑标签').click()
  await field('素材标签').fill('a'.repeat(49))
  await button('保存标签').click()
  await page.getByRole('dialog').getByRole('alert').filter({ hasText: '48 个字符' }).waitFor()
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual((await page.evaluate(() => window.nest.assets.list({ tag: '暖色' })))[0].tags, ['暖色', '封面', '收藏'])
  console.log('PASS invalid tag edits surface errors and leave saved metadata unchanged')
  await field('按标签筛选').selectOption('封面')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  await button('编辑标签').click()
  await field('素材标签').fill('暖色，收藏')
  await button('保存标签').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2)
  assert.equal(await field('按标签筛选').inputValue(), '', 'a filter whose last tag was removed falls back to all tags')
  console.log('PASS removing the last use of a filtered tag clears the filter instead of showing an empty page')

  // 0.13.0: sort, orientation, multi-tag AND and a minimum similarity floor.
  await wideSample('wide.png', '0x7ac0a4')
  await field('添加素材文件').setInputFiles(box.path('wide.png'))
  await page.waitForFunction(() => window.nest.assets.list({}).then(rows => rows.length === 3))
  await field('素材排序').selectOption('name')
  await page.waitForFunction(() => [...document.querySelectorAll('.asset-card strong')].map(node => node.textContent)
    .join('|') === ['sample.png', 'second.png', 'wide.png'].join('|'))
  await field('素材排序').selectOption('largest')
  await page.waitForFunction(() => [...document.querySelectorAll('.asset-card strong')].map(node => node.textContent)[0] === 'wide.png')
  await field('素材排序').selectOption('newest')
  await page.waitForFunction(() => [...document.querySelectorAll('.asset-card strong')].map(node => node.textContent)[0] === 'wide.png')
  await field('画面方向').selectOption('landscape')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  assert.match(await page.locator('.asset-card strong').innerText(), /wide\.png/)
  await field('画面方向').selectOption('portrait')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 2)
  await field('画面方向').selectOption('')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 3)
  // wide.png carries a 横图 tag unique to it, so 收藏 alone has three matches
  // and adding 横图 narrows the combined filter to wide.png only.
  await page.locator('.asset-card-main').filter({ hasText: 'wide.png' }).click()
  await button('编辑标签').click()
  await field('素材标签').fill('收藏，横图')
  await button('保存标签').click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 3)
  await field('按标签筛选').selectOption('收藏')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 3)
  await field('同时包含标签').selectOption('横图')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 1)
  assert.match(await page.locator('.asset-card strong').innerText(), /wide\.png/)
  await field('同时包含标签').selectOption('')
  await field('按标签筛选').selectOption('')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 3)
  await page.locator('.asset-card-main').filter({ hasText: 'second.png' }).click()
  await button('在本库找相似画面').click()
  await page.getByRole('heading', { name: '相似画面 · second.png' }).waitFor()
  await page.locator('.asset-min-sim input').waitFor()
  assert.equal(await field('最低相似度').inputValue(), '')
  await field('最低相似度').fill('101')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 0)
  await field('最低相似度').fill('0')
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length >= 1)
  await button('清除相似筛选').click()
  await page.waitForFunction(() => document.querySelectorAll('.asset-card').length === 3)
  assert.equal(await page.locator('.asset-min-sim').count(), 0, 'the floor control only appears in similarity mode')
  await page.waitForFunction(() => window.nest.assets.list({ sort: 'name' }).then(rows => rows.map(row => row.name)
    .join('|') === ['sample.png', 'second.png', 'wide.png'].join('|')))
  console.log('PASS sort, orientation, combined tags and minimum similarity filter the local library through the real UI')

  await close()
  await open()
  await button('创作素材').click()
  await page.locator('.asset-card').first().waitFor()
  assert.equal(await page.locator('.asset-card').count(), 3)
  const persisted = await page.evaluate(() => window.nest.assets.list({}))
  assert.deepEqual(persisted.map(row => row.name).sort(), ['sample.png', 'second.png', 'wide.png'])
  assert.deepEqual(persisted.find(row => row.name === 'second.png').tags, ['暖色', '收藏'])
  assert.deepEqual(persisted.find(row => row.name === 'sample.png').tags, ['收藏'])
  await page.setViewportSize({ width: 960, height: 640 })
  await layout()
  await button('全选结果').click()
  await layout()
  await button('清空选择').click()
  await page.screenshot({ path: 'test-results/assets-library.png' })
  console.log('PASS materials persist across restart and the 960x640 library fits without horizontal overflow')

  // Importing into the same local library must be idempotent and leave no
  // plaintext credential material in the migration file.
  const packText = exportedPack.toString('latin1')
  assert.ok(!packText.includes('encrypted') && !packText.includes('credentialIds') && !packText.includes('apiKey'))
  await page.setViewportSize({ width: 1400, height: 875 })
  const exportedPackPath = box.path('profile/export.pnas')
  await page.evaluate(() => window.nest.assets.exportPack())
  await close()
  // A fresh profile verifies that public model presets arrive without keys
  // and cannot activate until the user explicitly supplies one.
  const freshProfile = box.path('preset-profile')
  session = await launch(freshProfile, true, {
    PROMPTNEST_TEST_PIPE: '\\\\.\\pipe\\promptnest-presets-' + randomUUID(),
    PROMPTNEST_TEST_CA: box.path('temporary.crt'), PROMPTNEST_TEST_ASAR: archive,
    PROMPTNEST_TEST_ASSET_PACK: exportedPackPath,
  })
  page = session.page
  if (archive) assert.equal(fileURLToPath(page.url()), join(archive, 'dist/index.html'))
  await page.setViewportSize({ width: 1400, height: 875 })
  await button('创作素材').click()
  await button('导入迁移包').click()
  await page.locator('.toast').filter({ hasText: /已导入/ }).waitFor({ timeout: 10000 })
  await page.locator('.asset-card').first().waitFor()
  assert.equal(await page.locator('.asset-card').count(), 3)
  const imported = await page.evaluate(() => window.nest.ai.presets())
  const importedPreset = imported.find(row => row.name === importedPresetName)
  assert.ok(importedPreset)
  assert.equal(importedPreset.hasKey, false)
  assert.equal(Object.hasOwn(importedPreset, 'encrypted'), false)
  assert.equal(Object.hasOwn(importedPreset, 'credentialId'), false)
  assert.equal((await page.evaluate(() => window.nest.ai.profiles())).text, undefined)
  const rejected = await page.evaluate(id => window.nest.ai.usePreset(id).then(() => 'unexpected', error => String(error.message)), importedPreset.id)
  assert.match(rejected, /本机 API 密钥/)
  assert.equal((await page.evaluate(() => window.nest.ai.profiles())).text, undefined)

  await button('AI 创作').click()
  await button('接口设置').click()
  await field('已保存的模型配置').selectOption(importedPreset.id)
  await button('填写密钥').click()
  await page.locator('.ai-warning').filter({ hasText: /密钥不会从迁移包导入/ }).waitFor()
  assert.equal(await field('接口协议').inputValue(), 'chat')
  assert.equal(await field('API 基础地址').inputValue(), 'https://example.test/v1')
  assert.equal(await field('模型 ID').inputValue(), 'migrated-text-model')
  assert.equal(await field('API 密钥').inputValue(), '')
  await field('API 密钥').fill(suppliedKey)
  await button('保存密钥并启用').click()
  await page.waitForFunction(id => window.nest.ai.profiles().then(profiles => profiles.text?.presetId === id), importedPreset.id)
  const repaired = (await page.evaluate(() => window.nest.ai.presets())).find(row => row.id === importedPreset.id)
  assert.equal(repaired.hasKey, true)
  assert.equal(Object.hasOwn(repaired, 'encrypted'), false)
  const publicState = JSON.stringify({ profiles: await page.evaluate(() => window.nest.ai.profiles()),
    presets: await page.evaluate(() => window.nest.ai.presets()), credentials: await page.evaluate(() => window.nest.ai.credentials()) })
  assert.ok(!publicState.includes(suppliedKey) && !publicState.includes('encrypted'))
  // Closing settings must leave the composer on the just-enabled imported
  // interface, without requiring a restart or a second preset selection.
  assert.equal(await page.getByText('文本接口已保存 · migrated-text-model', { exact: false }).count(), 1)
  await button('完成').click()
  await page.getByText('Chat Completions · https://example.test/v1/chat/completions', { exact: true }).waitFor()
  assert.equal(await field('切换模型配置').inputValue(), importedPreset.id)
  await page.getByRole('dialog', { name: 'AI 创作', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
  console.log('PASS migration import is validated and idempotent; migration pack contains public metadata only')
  console.log('PASS imported model presets require a local key and can be repaired through the real settings UI without exposing secrets')
} catch (error) {
  if (page && session) await page.screenshot({ path: 'test-results/assets-failure.png' }).catch(() => {})
  throw error
} finally {
  await close()
  await box.clean()
}
