import assert from 'node:assert/strict'
import { launch, sandbox } from './launch.mjs'
import { readFile, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const box = await sandbox()
let instance
const profile = box.path('library')
const testingDialogs = !process.env.PROMPTNEST_PACKAGE
const name = '手绘风格宠物肖像'
const edited = '手绘风格宠物肖像 · 第二版'
const button = (root, label) => root.getByRole('button', { name: label, exact: true })
const input = (root, label) => root.getByLabel(label, { exact: true })
const nav = (root, title) => root.locator('button.nav-item[title="' + title + '"]')
const modal = page => page.locator('dialog[open]')
async function save(page) {
  await button(modal(page), '保存').click()
  await modal(page).waitFor({ state: 'hidden' })
}
async function heading(page, title) {
  await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor()
}
async function restart() {
  if (instance) {
    assert.deepEqual(instance.errors, [])
    await instance.close()
  }
  instance = await launch(profile, testingDialogs)
  return instance.page
}
try {
  let page = await restart()
  await heading(page, '电影感城市街拍')
  assert.equal(await page.locator('.entry').count(), 7)
  await nav(page, '视频生成').click()
  await heading(page, '产品广告短片分镜')
  await page.getByText('镜头与运镜', { exact: true }).waitFor()
  await button(page, '新建提示词').click()
  assert.equal(await modal(page).locator('select').first().inputValue(), 'video')
  await input(modal(page), '标题').fill('样片镜头')
  await input(modal(page), '提示词正文').fill('穿过雨后的街道')
  await input(modal(page), '分镜与动作').fill('转入小巷，停留在雨滴上')
  await input(modal(page), '时长').fill('6 秒')
  await input(modal(page), '镜头与运镜').fill('平滑推进')
  await save(page)
  await heading(page, '样片镜头')
  await page.getByText('平滑推进', { exact: true }).waitFor()
  await nav(page, '生图提示词').click()
  await page.keyboard.press('Control+n')
  await input(modal(page), '标题').fill(name)
  await input(modal(page), '提示词正文').fill('水彩手绘{{ 主体 }}，背景为{{颜色}}。')
  await input(modal(page), '负面提示词').fill('过曝，模糊')
  await input(modal(page), '画幅比例').fill('4:5')
  await input(modal(page), '主体').fill('橘猫')
  await input(modal(page), '颜色').fill('淡黄色')
  await input(modal(page), '标签').fill('水彩，肖像')
  await input(modal(page), '文件夹').fill('我的画稿')
  await page.keyboard.press('Control+s')
  await heading(page, name)
  await page.locator('.tabs button').filter({ hasText: '填写变量' }).click()
  await input(page, '主体').fill('小狗')
  await page.locator('.preview').filter({ hasText: '水彩手绘小狗，背景为淡黄色。' }).waitFor()
  if (testingDialogs) {
    await button(page, '复制提示词').click()
    await page.getByText('已复制 1 次', { exact: true }).waitFor()
    const text = await readFile(join(profile, 'clipboard.txt'), 'utf8')
    assert.match(text, /水彩手绘小狗/)
    assert.match(text, /\[画幅比例\]\n4:5/)
    await nav(page, '最近使用').click()
    await heading(page, name)
  }
  await button(page.locator('.detail'), '收藏').click()
  await nav(page, '我的收藏').click()
  await heading(page, name)
  await button(page, '编辑').click()
  await input(modal(page), '标题').fill(edited)
  await save(page)
  await heading(page, edited)
  await page.locator('.tabs button').filter({ hasText: '版本历史' }).click()
  await page.locator('.version-head').first().click()
  await button(page, '恢复此版本').click()
  await heading(page, name)
  await button(page, '更多操作').click()
  await button(page, '移入回收站').click()
  await nav(page, '回收站').click()
  await heading(page, name)
  await button(page, '恢复提示词').click()
  await heading(page, name)
  await nav(page, '我的画稿').click()
  assert.equal(await page.locator('.entry').count(), 1)
  await button(page, '新建自定义类型').click()
  await input(modal(page), '类型名称').fill('绘本分镜')
  await button(modal(page), '添加字段').click()
  await input(modal(page), '字段名称 1').fill('连续性要求')
  await input(modal(page), '输入方式 1').selectOption('multi')
  await save(page)
  await button(page.locator('.topbar'), '新建提示词').click()
  await input(modal(page), '标题').fill('海边的故事')
  await input(modal(page), '提示词正文').fill('海浪拍打沙滩')
  await input(modal(page), '连续性要求').fill('保持同样的主角服装')
  await save(page)
  await heading(page, '海边的故事')
  console.log('PASS desktop: image, video, custom, variables, favorites, versions, restore and folders')
  page = await restart()
  await page.keyboard.press('Control+k')
  await page.keyboard.type('4:5')
  await heading(page, name)
  await input(page, '搜索提示词').fill('主角服装')
  await heading(page, '海边的故事')
  await nav(page, '绘本分镜').click()
  assert.equal(await page.locator('.entry').count(), 1)
  await nav(page, '全部提示词').click()
  await button(page, '标签筛选').click()
  await input(page, '选择标签').selectOption('肖像')
  await heading(page, name)
  await button(page, '清除标签筛选').click()
  await nav(page, '导入与导出').click()
  if (testingDialogs) {
    await button(modal(page), '导出完整 JSON 备份').click()
    await page.locator('.toast').filter({ hasText: '已导出' }).waitFor()
    const json = JSON.parse(await readFile(join(profile, 'export.json'), 'utf8'))
    assert.equal(json.documents.length, 11)
    await modal(page).locator('input[type=file]').setInputFiles(join(profile, 'export.json'))
    await button(modal(page), '确认合并').click()
    await page.locator('.toast').filter({ hasText: '已导入 0 条' }).waitFor()
    await nav(page, '导入与导出').click()
  }
  await modal(page).locator('input[type=file]').setInputFiles({
    name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from('标题,类型,正文\n测试导入,生图提示词,"云山,海面"'),
  })
  await button(modal(page), '确认合并').click()
  await heading(page, '测试导入')
  await nav(page, '同步设置').click()
  await button(modal(page), '共享目录').click()
  if (testingDialogs) {
    const drive = join(profile, 'drive')
    await mkdir(drive, { recursive: true })
    await button(modal(page), '选择目录').click()
    await button(modal(page), '保存设置').click()
    await page.locator('.sync-status').filter({ hasText: '已同步' }).waitFor()
    assert.ok((await readdir(join(drive, 'PromptNest.library'))).length >= 5)
    page = await restart()
    await page.locator('.sync-status').filter({ hasText: '已同步' }).waitFor()
  } else await button(modal(page), '取消').click()
  assert.deepEqual(instance.errors, [])
  console.log('PASS desktop: restart, search, tag, CSV import, sync settings')
  if (testingDialogs) console.log('PASS desktop: copy payload, JSON export/reimport, shared folder writes and restart')
} catch (error) {
  if (instance && !instance.page.isClosed()) {
    await instance.page.screenshot({ path: 'test-results/error.png' })
    console.log('UI errors', instance.errors, (await instance.page.locator('body').innerText()).slice(-600))
  }
  throw error
} finally {
  if (instance) await instance.close()
  await box.clean()
}

