import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch, sandbox } from './launch.mjs'

const tcp = process.argv.includes('--tcp')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (!tcp && process.env.PROMPTNEST_PACKAGE) throw new Error('Named pipe fixtures require a development build. Use --tcp for packaged TCP tests.')
const box = await sandbox()
const pipe = '\\\\.\\pipe\\promptnest-' + randomUUID()
const secret = randomBytes(32).toString('base64url')
const open = name => launch(box.path(name), !tcp, tcp ? {} : { PROMPTNEST_TEST_PIPE: pipe })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
let first, second, service
async function connect(page) {
  await button(page, '同步设置').click()
  await button(page, '自托管服务').click()
  const address = tcp ? 'http://127.0.0.1:' + service.address().port : 'https://promptnest.test'
  await field(page, '服务地址').fill(address)
  await field(page, '同步密钥').fill(secret)
  await button(page, '保存设置').click()
  await page.waitForFunction(() => document.querySelector('dialog .error') || /已同步|同步失败/.test(document.querySelector('.sync-status')?.innerText))
  const error = await page.evaluate(async () => document.querySelector('dialog .error')?.textContent || (await window.nest.read()).status.error)
  if (error) throw new Error(error.replaceAll(secret, '[redacted]'))
}

try {
  const archive = resolve(root, 'release/PromptNest-SyncServer-0.1.0.zip')
  if (!existsSync(archive)) throw new Error('缺少同步服务发行包，请先运行 npm run package:server。')
  execFileSync('tar.exe', ['-xf', archive, '-C', box.path('.')], { windowsHide: true })
  const { createSyncServer } = await import(pathToFileURL(box.path('server/service.mjs')))
  service = createSyncServer({ filename: box.path('service.sqlite'), secret })
  if (tcp) service.listen(0, '127.0.0.1')
  else service.listen(pipe)
  await once(service, 'listening')

  first = await open('first')
  const a = first.page
  await button(a, '影像工作台').click()
  await button(a, '进入图生视频').click()
  await field(a, '首帧图片').setInputFiles(resolve(root, 'src/mark.png'))
  await a.getByAltText('首帧', { exact: true }).waitFor()
  await a.locator('.budget summary').click()
  await field(a, '每段视频用量').fill('51749')
  const original = '抬眼看向站台入口，手臂不动'
  await field(a, '主要动作').fill(original)
  await button(a, '存入提示词库').click()
  await button(a, '查看已存版本').click()
  await connect(a)

  second = await open('second')
  const b = second.page
  await connect(b)
  await b.locator('.prompt-block').filter({ hasText: original }).waitFor()
  await button(b, '精修').click()
  assert.equal(await field(b, '主要动作').inputValue(), original)
  assert.equal(await b.locator('.frame-info').count(), 0)
  assert.equal(await field(b, '每段视频用量').inputValue(), '')
  const updated = '抬眼之后轻轻点头'
  await field(b, '主要动作').fill(updated)
  await button(b, '更新到提示词库').click()
  await b.locator('.toast').filter({ hasText: '影像创作' }).waitFor()
  await b.evaluate(() => window.nest.sync())
  assert.deepEqual(first.errors, [])
  await first.close()
  first = null
  first = await open('first')
  await first.page.locator('.prompt-block').filter({ hasText: updated }).waitFor()
  const doc = await first.page.evaluate(async () => (await window.nest.read()).documents.find(item => item.studio))
  assert.equal(doc.studio.action, updated)
  assert.equal(doc.history[0].content.studio.action, original)
  assert.doesNotMatch(JSON.stringify(doc), /mark\.png|51749/)
  assert.deepEqual(first.errors, [])
  assert.deepEqual(second.errors, [])
  console.log('PASS released 0.1.0 server over HTTP (' + (tcp ? 'loopback TCP' : 'Windows named pipe') + '), two Electron profiles, bidirectional shot edits, local data isolation, saved connection after restart')
} finally {
  await first?.close()
  await second?.close()
  if (service?.listening) await new Promise(resolve => service.close(resolve))
  await box.clean()
}
