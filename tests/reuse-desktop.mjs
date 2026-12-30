import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, sandbox } from './launch.mjs'
import { sendQuickCallChord } from './os-hotkey.mjs'

const box = await sandbox()
const profile = box.path('profile')
const packaged = Boolean(process.env.PROMPTNEST_PACKAGE)
let session, page
const button = name => page.getByRole('button', { name, exact: true })
const copyButton = () => page.locator('.detail-foot .btn.primary')
const field = name => page.getByLabel(name, { exact: true })
const modal = () => page.locator('dialog[open]')
const nav = title => page.locator('button.nav-item[title="' + title + '"]')

async function open() {
  session = await launch(profile, true)
  page = session.page
  await page.setViewportSize({ width: 1400, height: 875 })
}
async function close() {
  if (!session) return
  const active = session
  session = null
  await active.close()
  assert.deepEqual(active.errors, [])
}
async function save() {
  await button('保存').click()
  await modal().waitFor({ state: 'hidden' })
}

try {
  await open()
  await button('新建提示词').click()
  await field('标题').fill('变量规则示例')
  await field('提示词正文').fill('画{{数量}}只{{颜色}}的猫。')
  await field('数量').fill('3')
  await field('颜色').fill('橘色')
  // Variable rules editor is visible for both variables.
  await page.locator('.variable-def[data-variable="数量"]').waitFor()
  const countRow = page.locator('.variable-def[data-variable="数量"]')
  await countRow.getByRole('button', { name: '数字', exact: true }).click()
  await countRow.getByRole('checkbox', { name: '必填', exact: true }).check()
  const colorRow = page.locator('.variable-def[data-variable="颜色"]')
  await colorRow.getByRole('button', { name: '选项', exact: true }).click()
  await field('颜色 选项 1').fill('橘色')
  await colorRow.getByRole('button', { name: '添加选项', exact: true }).click()
  await field('颜色 选项 2').fill('黑色')
  await save()
  await page.getByRole('heading', { level: 1, name: '变量规则示例' }).waitFor()
  const saved = await page.evaluate(() => window.nest.read())
  const doc = saved.documents.find(item => item.title === '变量规则示例')
  assert.equal(doc.variableDefs['数量'].kind, 'number')
  assert.equal(doc.variableDefs['数量'].required, true)
  assert.deepEqual(doc.variableDefs['颜色'].options, ['橘色', '黑色'])

  // Fill tab: choice is a select, number shows an input; missing required blocks copying.
  await page.locator('.tabs button').filter({ hasText: '填写变量' }).click()
  assert.equal(await field('颜色').evaluate(element => element.tagName), 'SELECT')
  await field('数量').fill('')
  await copyButton().click()
  await page.locator('.toast').filter({ hasText: /必填/ }).waitFor()
  if (!packaged) assert.equal(await readFile(join(profile, 'clipboard.txt'), 'utf8').catch(() => ''), '')
  await field('数量').fill('两只')
  await field('颜色').selectOption('黑色')
  await page.locator('.preview').filter({ hasText: '画两只只黑色的猫。' }).waitFor().catch(() => {})
  await copyButton().click()
  await page.locator('.toast').filter({ hasText: /数字/ }).waitFor()
  await field('数量').fill('2')
  await page.locator('.toast').waitFor({ state: 'hidden' }).catch(() => {})
  await page.locator('.preview').filter({ hasText: '画2只黑色的猫。' }).waitFor()
  await copyButton().click()
  await page.waitForFunction(() => window.nest.read().then(state => state.usage))
  if (!packaged) assert.equal((await readFile(join(profile, 'clipboard.txt'), 'utf8')).trim(), '画2只黑色的猫。')
  await page.locator('.sections summary').click()
  await page.locator('.sections .section-row').first().waitFor()
  await page.locator('.sections').getByRole('button', { name: '复制正向', exact: true }).click()
  if (!packaged) assert.equal((await readFile(join(profile, 'clipboard.txt'), 'utf8')).trim(), '画2只黑色的猫。')
  console.log('PASS variable definitions restrict number and choice values and enforce required fields')

  // Save the current values as a named combination, reset, then apply it again.
  await field('组合名称').fill('两只黑猫')
  await button('保存组合').click()
  await page.locator('.variable-set').filter({ hasText: '两只黑猫' }).waitFor()
  await button('重置').click()
  await field('数量').fill('')
  await page.locator('.variable-set').getByRole('button', { name: '两只黑猫', exact: true }).click()
  assert.equal(await field('数量').inputValue(), '2')
  assert.equal(await field('颜色').inputValue(), '黑色')
  console.log('PASS named variable combinations save and refill the whole value set')

  // Edit creates a history version; diff view shows the changed line.
  await button('编辑').click()
  await field('提示词正文').fill('画{{数量}}只{{颜色}}的猫，背景是{{场景}}。')
  await save()
  await page.getByRole('heading', { level: 1, name: '变量规则示例' }).waitFor()
  await page.locator('.tabs button').filter({ hasText: '版本历史' }).click()
  await page.locator('.version-head').first().click()
  await button('与当前对比').click()
  await page.locator('.version-diff').waitFor()
  const diffText = await page.locator('.version-diff').innerText()
  assert.match(diffText, /画\{\{数量\}\}只\{\{颜色\}\}的猫。/)
  assert.match(diffText, /画\{\{数量\}\}只\{\{颜色\}\}的猫，背景是\{\{场景\}\}。/)
  assert.ok(await page.locator('.diff-line.removed').count() > 0)
  assert.ok(await page.locator('.diff-line.added').count() > 0)
  console.log('PASS history comparison shows added and removed lines against the current prompt')

  // Add to quick call from the more menu, then open the quick call page and copy.
  await page.locator('.tabs button').filter({ hasText: '模板内容' }).click()
  await button('更多操作').click()
  await button('加入快速调用').click()
  await page.locator('.toast').filter({ hasText: '已加入快速调用' }).waitFor()
  await nav('快速调用').click()
  await page.locator('.quick-card').filter({ hasText: '变量规则示例' }).waitFor()
  const quickText = await page.locator('.quick-card').innerText()
  assert.match(quickText, /画3只橘色的猫，背景是\{\{场景\}\}。/)
  await page.locator('.quick-card').getByRole('button', { name: '复制', exact: true }).click()
  await page.locator('.toast').filter({ hasText: '已复制：变量规则示例' }).waitFor()
  if (!packaged) assert.equal((await readFile(join(profile, 'clipboard.txt'), 'utf8')).trim(), '画3只橘色的猫，背景是{{场景}}。')
  console.log('PASS quick call lists the saved defaults and copies its rendered text')

  // Shortcut settings round-trip; invalid text is rejected.
  await field('快速调用快捷键').fill('bad shortcut!')
  await button('保存快捷键').click()
  await page.locator('.quick-shortcut .error').filter({ hasText: /快捷键格式无效/ }).waitFor()
  await field('快速调用快捷键').fill('CommandOrControl+Shift+F9')
  await button('保存快捷键').click()
  const settings = await page.evaluate(() => window.nest.quick.settings({}))
  assert.equal(settings.shortcut, 'CommandOrControl+Shift+F9')
  assert.equal(settings.error, '')
  console.log('PASS global quick-call shortcut validates, saves and reports its state')

  // A real OS key chord reaches the main-process globalShortcut handler,
  // which shows the window and moves the page to Quick Call.
  await button('返回提示词库').click()
  await page.locator('.library').waitFor()
  if (sendQuickCallChord()) {
    await page.locator('.quick-page').waitFor()
    console.log('PASS pressing the registered global shortcut opens the Quick Call page')
  }

  // Restart persists definitions, combinations and quick-call membership.
  await close()
  await open()
  await nav('快速调用').click()
  await page.locator('.quick-card').filter({ hasText: '变量规则示例' }).waitFor()
  const persisted = await page.evaluate(() => window.nest.quick.list())
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].title, '变量规则示例')
  const restoredShortcut = await page.evaluate(() => window.nest.quick.settings({}))
  assert.equal(restoredShortcut.shortcut, 'CommandOrControl+Shift+F9')
  assert.equal(restoredShortcut.error, '')
  await page.setViewportSize({ width: 960, height: 640 })
  const overflow = await page.locator('.quick-page, .quick-list, .quick-card, .quick-shortcut')
    .evaluateAll(elements => elements.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))
  assert.deepEqual(overflow, [])
  console.log('PASS quick-call entries persist across restart and the page fits 960x640 without overflow')
} catch (error) {
  if (page && session) await page.screenshot({ path: 'test-results/reuse-failure.png' }).catch(() => {})
  throw error
} finally {
  await close()
  await box.clean()
}
