import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { launch, sandbox } from './launch.mjs'
import { openLocal } from '../desktop/storage.mjs'
import { synchronizer } from '../desktop/sync.mjs'

const box = await sandbox()
const drive = box.path('drive')
await mkdir(drive)
const all = []
const btn = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const settings = async page => btn(page, '同步设置').click()
async function desktop(name) {
  // Installed builds use native directory pickers. Start them with an existing test connection.
  if (process.env.PROMPTNEST_PACKAGE) {
    await mkdir(box.path(name))
    const db = openLocal(join(box.path(name), 'library.sqlite'))
    const sync = synchronizer(db, null, () => {})
    try { await sync.configure({ mode: 'folder', folder: drive }) }
    finally { sync.close(); db.close() }
  }
  const instance = await launch(box.path(name), true, { PROMPTNEST_TEST_DRIVE: drive })
  all.push(instance)
  const { page } = instance
  if (!process.env.PROMPTNEST_PACKAGE) {
    await settings(page)
    await btn(page, '共享目录').click()
    await btn(page, '选择目录').click()
    await btn(page, '保存设置').click()
  }
  await page.locator('.sync-status').filter({ hasText: '已同步' }).waitFor()
  return page
}

async function pull(page) {
  await settings(page)
  await btn(page, '立即同步').click()
  await btn(page, '取消').click()
  await page.locator('.sync-status').filter({ hasText: '已同步' }).waitFor()
}
const title = '独立窗口互传'
try {
  const first = await desktop('first')
  const second = await desktop('second')
  await btn(first, '新建提示词').click()
  await first.getByLabel('标题', { exact: true }).fill(title)
  await first.getByLabel('提示词正文', { exact: true }).fill('原始版本')
  await btn(first, '保存').click()
  await first.getByRole('heading', { name: title }).waitFor()
  await pull(first)
  await pull(second)
  await second.getByRole('heading', { name: title }).waitFor()
  await btn(second, '编辑').click()
  await second.getByLabel('提示词正文', { exact: true }).fill('第二台电脑已修改')
  await btn(second, '保存').click()
  await pull(second)
  await pull(first)
  await first.getByText('第二台电脑已修改', { exact: true }).last().waitFor()
  await btn(first, '更多操作').click()
  await btn(first, '移入回收站').click()
  await pull(first)
  await pull(second)
  await second.locator('button[title="回收站"]').click()
  await second.getByRole('heading', { name: title }).waitFor()
  await btn(second, '恢复提示词').click()
  await pull(second)
  await pull(first)
  await first.getByRole('heading', { name: title }).waitFor()
  // Keep an editor open while the other machine pushes a new revision.
  await btn(first, '编辑').click()
  await first.getByLabel('提示词正文', { exact: true }).fill('第一台未保存的草稿')
  await btn(second, '编辑').click()
  await second.getByLabel('提示词正文', { exact: true }).fill('第二台刚刚保存的版本')
  await btn(second, '保存').click()
  await pull(second)
  await first.evaluate(() => window.nest.sync())
  await btn(first, '保存').click()
  await first.locator('.conflict').waitFor()
  await btn(first, '查看原记录').click()
  await first.locator('.prompt-block').filter({ hasText: '第二台刚刚保存的版本' }).waitFor()
  await pull(first)
  await pull(second)
  await second.locator('button[title="冲突副本"]').click()
  await second.locator('.prompt-block').filter({ hasText: '第一台未保存的草稿' }).waitFor()
  await btn(second, '保留为独立记录').click()
  await second.locator('button[title="冲突副本"]').waitFor({ state: 'hidden' })
  await btn(first, '影像工作台').click()
  await btn(first, '存入提示词库').click()
  await btn(first, '查看已存版本').click()
  await pull(first)
  await pull(second)
  await second.locator('button[title="全部提示词"]').click()
  await second.getByLabel('搜索提示词', { exact: true }).fill('雨夜车站')
  await second.getByRole('heading', { name: '雨夜车站 · 转头 · 第1段 · 首帧生图', exact: true }).waitFor()
  await second.locator('.prompt-block').filter({ hasText: '灰绿色风衣' }).first().waitFor()
  await btn(second, '精修').click()
  assert.equal(await field(second, '镜头名称').inputValue(), '雨夜车站 · 转头')
  assert.ok((await field(second, '主体与外观').inputValue()).endsWith('银色圆耳钉'))
  assert.ok((await field(second, '构图与留白').inputValue()).includes('平视中近景'))
  await btn(second, '更新到提示词库').waitFor()
  await btn(second, '进入图生视频').click()
  await field(second, '结束状态').fill('视线朝向远处')
  await btn(second, '接下一段').click()
  const linked = {
    '主要动作': '目光下移，停在长椅边缘', '结束状态': '轻轻低头，左肩保持原位',
    '与上一段的衔接': '承接之前的侧脸角度', '时长（秒）': '7.5', '自定义运镜': '平行向左半米',
    '视频模型': '测试视频模型', '负面提示词': '闪烁，耳饰变形', '环境微动': '微风拂过领口',
  }
  await field(second, '运镜方式').selectOption('custom')
  for (const [name, value] of Object.entries(linked)) await field(second, name).fill(value)
  await second.locator('summary').filter({ hasText: '首帧与目标图设定' }).click()
  const image = { '生图模型': '首帧模型', '光向与色温': '月台冷白顶光', '生图负面提示词': '过曝，水印' }
  for (const [name, value] of Object.entries(image)) await field(second, name).fill(value)
  await second.locator('.budget summary').click()
  await field(second, '每段视频用量').fill('42112')
  await field(second, '本次额度上限').fill('98821')
  const motion = await second.locator('.composed').innerText()
  assert.ok(!motion.includes(image['光向与色温']))
  await btn(second, '目标尾帧生图词').click()
  const target = await second.locator('.composed').innerText()
  assert.ok(target.includes(image['光向与色温']))
  await btn(second, '续拍视频词').click()
  await btn(second, '存入提示词库').click()
  await btn(second, '查看已存版本').click()
  await pull(second)
  await pull(first)
  await field(first, '搜索提示词').fill('月台冷白顶光')
  const clipTitle = '雨夜车站 · 转头 · 第2段 · 首尾帧续拍'
  await first.getByRole('heading', { name: clipTitle, exact: true }).waitFor()
  await first.locator('.shot-settings summary').click()
  await first.getByText(image['光向与色温'], { exact: true }).waitFor()
  await btn(first, '精修').click()
  assert.equal(await btn(first, '首尾帧续拍').getAttribute('aria-pressed'), 'true')
  assert.equal(await field(first, '切换镜头草稿').locator('option:checked').innerText(), '雨夜车站 · 转头 · 第 2 段')
  assert.equal(await field(first, '首帧状态').inputValue(), '视线朝向远处')
  assert.equal(await field(first, '运镜方式').inputValue(), 'custom')
  for (const [name, value] of Object.entries({ ...linked, ...image })) assert.equal(await field(first, name).inputValue(), value)
  assert.equal(await field(first, '每段视频用量').inputValue(), '')
  assert.equal(await field(first, '本次额度上限').inputValue(), '')
  assert.equal(await first.locator('.composed').innerText(), motion)
  await btn(first, '目标尾帧生图词').click()
  assert.equal(await first.locator('.composed').innerText(), target)
  await btn(first, '续拍视频词').click()
  const changed = '目光向右下方移动，肩膀固定'
  await field(first, '主要动作').fill(changed)
  await btn(first, '更新到提示词库').click()
  await btn(first, '查看已存版本').click()
  await pull(first)
  await pull(second)
  await second.locator('.prompt-block').filter({ hasText: changed }).waitFor()
  assert.equal(await second.locator('.entry').filter({ hasText: clipTitle }).count(), 1)
  await second.locator('.tabs button').filter({ hasText: '版本历史' }).click()
  await second.locator('.version-head').first().click()
  await second.locator('.version-body .shot-settings summary').click()
  await second.getByText(linked['主要动作'], { exact: true }).waitFor()
  // Opening the local draft after a remote change must not overwrite that change.
  await btn(second, '影像工作台').click()
  assert.equal(await field(second, '主要动作').inputValue(), linked['主要动作'])
  assert.equal(await field(second, '每段视频用量').inputValue(), '42112')
  await second.getByText(/资料库已有更新，保存时会另建记录/).waitFor()
  await field(second, '主要动作').fill('保留本机的另一种动作')
  await btn(second, '另存为新记录').click()
  await btn(second, '更新到提示词库').waitFor()
  await btn(second, '查看已存版本').click()
  await pull(second)
  await pull(first)
  await field(first, '搜索提示词').fill('月台冷白顶光')
  await first.locator('.entry').nth(1).waitFor()
  assert.equal(await first.locator('.entry').count(), 2)
  await field(first, '搜索提示词').fill(changed)
  await first.locator('.prompt-block').filter({ hasText: changed }).waitFor()
  await field(first, '搜索提示词').fill('保留本机的另一种动作')
  await first.locator('.prompt-block').filter({ hasText: '保留本机的另一种动作' }).waitFor()
  for (const instance of all) assert.deepEqual(instance.errors, [])
  console.log('PASS two Electron windows: separate SQLite profiles -> shared folder -> bidirectional edit, delete, restore, stale-editor conflict and resolution')
  console.log('PASS structured shots: image and continuation, search by lighting, custom camera, negative prompts, target, local-only budget, update, history and stale save-as')
} catch (error) {
  for (const [index, instance] of all.entries()) {
    if (!instance.page.isClosed()) await instance.page.screenshot({ path: 'test-results/pair-error-' + index + '.png' })
  }
  throw error
} finally {
  for (const instance of all) await instance.close()
  await box.clean()
}
