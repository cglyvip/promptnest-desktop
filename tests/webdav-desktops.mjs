import assert from 'node:assert/strict'
import { launch, sandbox } from './launch.mjs'
import { davServer } from './dav-server.mjs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { stageRuntime, createCertificate } from './tls-fixture.mjs'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const tcp = process.argv.includes('--tcp')
const tls = process.argv.includes('--tls')
const packaged = process.env.PROMPTNEST_PACKAGE
if (tls && tcp) throw new Error('Choose either --tls (named pipe) or --tcp (loopback).')
const settingsOnly = packaged && !tcp && !tls
const box = await sandbox()
const archive = packaged && tls ? resolve(dirname(packaged), 'resources/app.asar') : ''
const requestWait = { timeout: 23000 } // Allow the client's 20 s timeout to surface.

let server
async function open(name, timeout = false) {
  const instance = await launch(box.path(name), !tcp, tcp ? {} : {
    PROMPTNEST_TEST_PIPE: server.socketPath,
    PROMPTNEST_TEST_CA: tls ? box.path('temporary.crt') : '',
    PROMPTNEST_TEST_ASAR: archive,
    PROMPTNEST_TEST_TIMEOUT: timeout ? '1' : '',
  })
  if (archive && fileURLToPath(instance.page.url()) !== join(archive, 'dist/index.html')) {
    await instance.close()
    throw new Error('Expected the renderer from the selected release archive')
  }
  return instance
}
const btn = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const waitSync = page => page.locator('.sync-status').filter({ hasText: 'WebDAV 已同步' }).waitFor(requestWait)
const read = page => page.evaluate(() => window.nest.read())
const initialAction = '顺着雨丝向上看'
const revisedAction = '缓缓低下头'
const privateAction = '仅本机草稿中的动作'
const localPrice = '51749.6381'
function checkPrivateData(text) {
  for (const value of [server.password, server.url.replace(/\/$/, ''), '"encrypted"', 'mark.png', 'data:image/', localPrice, privateAction]) {
    assert.ok(!text.includes(value), 'Found private data in a synchronized file or backup')
  }
}

async function diagnoseLoopback() {
  // Only check this same disposable listener after the real app failed.
  console.error('The WebDAV fixture received 0 HTTP requests from Electron.')
  try {
    const probe = await fetch(server.url, { method: 'PROPFIND', redirect: 'manual', signal: AbortSignal.timeout(5000) })
    await probe.body?.cancel()
    console.error('Independent Node loopback request returned HTTP ' + probe.status)
  } catch (cause) {
    const code = cause.cause?.code ?? cause.name
    console.error('Independent Node loopback request failed before an HTTP response:', code)
    // Exercise the real offline path when both clients time out. The caller
    // still reports a failed TCP test, regardless of this diagnostic result.
    if (code === 'ETIMEDOUT' && !server.calls.length) await checkOfflineSetup()
  }
}

async function connect(page, initial) {
  await btn(page, '同步设置').click()
  await btn(page, 'WebDAV').click()
  await field(page, 'WebDAV 目录地址').fill(server.url)
  await field(page, '用户名').fill(server.username)
  if (initial) {
    await btn(page, '测试连接').click()
    await page.locator('dialog .error').filter({ hasText: '请填写 WebDAV' }).waitFor()
    if (settingsOnly) {
      await field(page, 'WebDAV 目录地址').fill('http://example.test/dav/')
      await btn(page, '测试连接').click()
      await page.locator('dialog .error').filter({ hasText: 'HTTPS' }).waitFor()
      await field(page, 'WebDAV 目录地址').fill('')
      await field(page, '用户名').fill('')
    } else {
      await field(page, '应用密码').fill('incorrect')
      await btn(page, '测试连接').click()
      const failure = page.locator('dialog .error')
      await failure.waitFor(requestWait)
      const message = (await failure.textContent()).replaceAll(server.password, '[redacted]')
      if (!message.includes('401')) {
        if (tcp && !server.calls.length) await diagnoseLoopback()
        throw new Error('WebDAV test expected a 401 response. ' + message)
      }
      assert.equal(await btn(page, '离线保存').count(), 0)
    }
    for (const [width, height] of [[960, 640], [1400, 875]]) {
      await page.setViewportSize({ width, height })
      assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.offsetHeight <= innerHeight && el.querySelector('.modal-body').scrollWidth <= el.querySelector('.modal-body').clientWidth + 1))
    }
    if (settingsOnly) {
      await page.screenshot({ path: 'test-results/webdav.png' })
      await btn(page, '取消').click()
      return
    }
  }
  await field(page, '应用密码').fill(server.password)
  if (initial && tls) {
    server.truncate.PROPFIND = 2
    await btn(page, '测试连接').click()
    await page.getByRole('alert').filter({ hasText: '连接中断' }).waitFor(requestWait)
    await btn(page, '离线保存').waitFor()
    assert.equal((await read(page)).status.mode, 'local')
    assert.deepEqual(server.calls, Array(3).fill('PROPFIND'))
    assert.equal(server.created, false)
  }
  await btn(page, '测试连接').click()
  await page.locator('.dav-success').waitFor(requestWait)
  if (initial) {
    assert.deepEqual(server.calls, Array(tls ? 4 : 2).fill('PROPFIND'))
    assert.equal(server.created, false)
  }
  await btn(page, '保存设置').click()
  await waitSync(page)
}
async function pull(page) {
  await page.evaluate(() => window.nest.sync())
  await waitSync(page)
}
async function refine(page, previous, next) {
  await page.locator('.prompt-block').filter({ hasText: previous }).waitFor()
  await btn(page, '精修').click()
  assert.equal(await field(page, '主要动作').inputValue(), previous)
  if (previous === initialAction) {
    assert.equal(await page.locator('.frame-info').count(), 0)
    assert.equal(await field(page, '每段视频用量').inputValue(), '')
  }
  await field(page, '主要动作').fill(next)
  await btn(page, '更新到提示词库').click()
  await page.locator('.toast').filter({ hasText: '影像创作' }).waitFor()
  await btn(page, '查看已存版本').click()
  await page.locator('.prompt-block').filter({ hasText: next }).waitFor()
}

async function checkTrash(first, second, id) {
  await btn(first, '更多操作').click()
  await btn(first, '移入回收站').click()
  await first.locator('.toast').filter({ hasText: '已移入回收站' }).waitFor()
  await pull(first)
  await pull(second)
  await second.locator('button[title="回收站"]').click()
  assert.ok((await read(second)).documents.find(doc => doc.id === id).deletedAt)
  await btn(second, '恢复提示词').click()
  await second.locator('.toast').filter({ hasText: '已从回收站恢复' }).waitFor()
  await pull(second)
  await pull(first)
  const restored = (await read(first)).documents.find(doc => doc.id === id)
  assert.equal(restored.deletedAt, null)
  assert.equal(restored.history[0].content.studio.action, initialAction)
}

async function checkOfflineSetup() {
  const before = server.files.size
  const title = '离线编写的镜头'
  let pending
  const offline = await open('offline', !tcp)
  try {
    const { page } = offline
    await page.setViewportSize({ width: 960, height: 640 })
    await btn(page, '同步设置').click()
    await btn(page, 'WebDAV').click()
    await field(page, 'WebDAV 目录地址').fill(server.url)
    await field(page, '用户名').fill(server.username)
    await field(page, '应用密码').fill(server.password)
    await btn(page, '测试连接').click()
    await page.getByRole('alert').filter({ hasText: '超时' }).waitFor(requestWait)
    await btn(page, '离线保存').waitFor()
    assert.equal((await read(page)).status.mode, 'local')
    await field(page, '应用密码').fill('')
    assert.equal(await btn(page, '离线保存').count(), 0)
    await field(page, '应用密码').fill(server.password)
    await btn(page, '保存设置').click()
    await btn(page, '离线保存').waitFor(requestWait)
    assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight))
    await btn(page, '离线保存').click()
    await page.locator('.sync-status').filter({ hasText: '待验证连接' }).waitFor()
    const { status } = await read(page)
    assert.equal(status.unverified, true)
    assert.equal(status.lastSyncAt, null)
    assert.ok(!JSON.stringify(status).includes(server.password))
    await btn(page, '影像工作台').click()
    await field(page, '镜头名称').fill(title)
    await btn(page, '存入提示词库').click()
    await btn(page, '查看已存版本').waitFor()
    const local = await read(page)
    pending = local.documents.find(doc => doc.studio?.title === title)
    assert.ok(pending)
    assert.equal(local.status.pending, 1)
    assert.equal(server.files.size, before)
    assert.deepEqual(offline.errors, [])
  } finally { await offline.close() }
  const db = new DatabaseSync(box.path('offline/library.sqlite'), { readOnly: true })
  try {
    const raw = db.prepare('SELECT value FROM meta WHERE id=1').get().value
    const { config } = JSON.parse(raw)
    assert.ok(config.unverified && config.encrypted && !config.password)
    assert.ok(!raw.includes(server.password))
  } finally { db.close() }
  const restored = await open('offline')
  try {
    if (tcp) {
      await restored.page.waitForFunction(async () => {
        const { status } = await window.nest.read()
        return !status.busy && status.unverified && status.error.includes('超时')
      }, null, requestWait)
      const current = await read(restored.page)
      assert.equal(current.status.pending, 1)
      assert.equal(current.status.lastSyncAt, null)
      assert.equal(current.status.paused, false)
      assert.deepEqual(current.documents.find(doc => doc.id === pending.id), pending)
      assert.equal(server.calls.length, 0)
      assert.deepEqual(restored.errors, [])
      console.log('PASS offline handling only: real TCP timeout, encrypted settings and one pending edit after restart')
      return
    }
    await waitSync(restored.page)
    const current = await read(restored.page)
    assert.equal(current.status.unverified, false)
    assert.equal(current.status.pending, 0)
    assert.deepEqual(current.documents.find(doc => doc.id === pending.id), pending)
    assert.equal(server.files.size, before + 1)
    const uploaded = [...server.files.values()].map(text => JSON.parse(text).doc).filter(doc => doc.id === pending.id)
    assert.deepEqual(uploaded, [pending])
    assert.deepEqual(restored.errors, [])
  } finally { await restored.close() }
  console.log('PASS injected connect timeout, opt-in offline save, real directory verification and one automatic upload on restart')
  return pending
}

let a, b
try {
  if (archive) await stageRuntime(box, packaged, archive)
  server = await davServer(tcp, tls ? await createCertificate(box) : null)
  a = await open('a')
  await connect(a.page, true)
  if (settingsOnly) {
    assert.equal(server.calls.length, 0)
    console.log('PASS packaged WebDAV settings, 2 layouts, input validation and screenshot (no network)')
  } else {
    await btn(a.page, '影像工作台').click()
    await btn(a.page, '进入图生视频').click()
    await field(a.page, '首帧图片').setInputFiles(resolve('src/mark.png'))
    await a.page.getByAltText('首帧', { exact: true }).waitFor()
    await a.page.locator('.budget summary').click()
    await field(a.page, '每段视频用量').fill(localPrice)
    await field(a.page, '主要动作').fill(initialAction)
    if (tls) server.truncate.GET = 1
    await btn(a.page, '存入提示词库').click()
    await btn(a.page, '查看已存版本').waitFor()
    await field(a.page, '主要动作').fill(privateAction)
    await btn(a.page, '查看已存版本').click()
    await pull(a.page)
    if (tls) {
      assert.deepEqual(server.calls.filter(method => method === 'PUT' || method === 'GET'), ['PUT', 'GET', 'GET'])
      console.log('PASS interrupted TLS directory reads offer offline save, interrupted verification GET retries without a second PUT')
    }
    b = await open('b')
    await connect(b.page, false)
    await refine(b.page, initialAction, revisedAction)
    await pull(b.page)
    assert.deepEqual(a.errors, [])
    await a.close()
    a = null
    a = await open('a')
    await a.page.locator('.prompt-block').filter({ hasText: revisedAction }).waitFor(requestWait)
    await btn(a.page, '同步设置').click()
    assert.equal(await field(a.page, '应用密码').inputValue(), '')
    await btn(a.page, '测试连接').click()
    await a.page.locator('.dav-success').waitFor(requestWait)
    await btn(a.page, '取消').click()
    const current = await read(a.page)
    const shot = current.documents.find(doc => doc.studio)
    assert.equal(shot.studio.action, revisedAction)
    assert.equal(shot.history[0].content.studio.action, initialAction)
    const snapshot = JSON.stringify(current)
    assert.ok(!snapshot.includes(server.password))
    assert.ok(!snapshot.includes('"encrypted"'))
    assert.equal(server.files.size, 2)
    if (!tcp) {
      await btn(a.page, '导入与导出').click()
      await btn(a.page, '导出完整 JSON 备份').click()
      await a.page.locator('.toast').filter({ hasText: '已导出' }).waitFor()
      const backup = await readFile(box.path('a/export.json'), 'utf8')
      checkPrivateData(backup)
      assert.deepEqual(JSON.parse(backup).documents.find(doc => doc.id === shot.id), shot)
      await btn(a.page, '关闭').click()
      console.log('PASS isolated JSON backup')
    }
    await btn(a.page, '影像工作台').click()
    assert.equal(await field(a.page, '主要动作').inputValue(), privateAction)
    assert.equal(await field(a.page, '每段视频用量').inputValue(), localPrice)
    await a.page.getByAltText('首帧', { exact: true }).waitFor()
    await btn(a.page, '查看已存版本').click()
    await checkTrash(a.page, b.page, shot.id)

    // Persist an unacknowledged edit, then let the other profile edit the
    // same version before the first profile can reconnect.
    const offline = '抬头看向左侧'
    const online = '转头看向身后'
    server.failed = 503
    await refine(a.page, revisedAction, offline)
    await a.page.evaluate(() => window.nest.sync())
    await a.page.locator('.sync-status').filter({ hasText: '同步失败' }).waitFor(requestWait)
    const { status } = await read(a.page)
    assert.match(status.error, /503/)
    assert.equal(status.pending, 1)
    assert.deepEqual(a.errors, [])
    await a.close()
    a = null
    server.failed = 0
    await refine(b.page, revisedAction, online)
    await pull(b.page)
    a = await open('a')
    await waitSync(a.page)
    await pull(b.page)
    const shots = async page => (await read(page)).documents.filter(doc => doc.studio).sort((x, y) => x.id.localeCompare(y.id))
    const merged = await shots(a.page)
    assert.deepEqual(merged, await shots(b.page))
    assert.deepEqual(merged.map(doc => doc.studio.action).sort(), [offline, online].sort())
    assert.equal(merged.filter(doc => doc.conflictOf === shot.id).length, 1)
    for (const doc of merged) assert.equal(doc.history[0].content.studio.action, revisedAction)
    assert.equal(server.files.size, 6)
    if (!tcp) {
      const pending = await checkOfflineSetup()
      await pull(b.page)
      const received = (await read(b.page)).documents.filter(doc => doc.studio?.title === pending.studio.title)
      assert.deepEqual(received, [pending])
    }
    for (const file of server.files.values()) checkPrivateData(file)
    console.log('PASS WebDAV history, trash and restore, retry after restart, both conflicting edits and local-only data isolation')
    assert.deepEqual(b.errors, [])
    if (tls) console.log('PASS ' + (archive ? 'staged release runtime and app.asar' : 'development Electron') + ' using native fetch over TLS via named pipe')
    if (tcp) console.log('PASS WebDAV over loopback TCP')
    console.log('PASS WebDAV two Electron profiles, read-only probe, auth, structured editing, encrypted password reuse after restart')
  }
  assert.deepEqual(a.errors, [])
} catch (error) {
  if (a && !a.page.isClosed()) console.log((await a.page.locator('dialog .error,.sync-status,.toast').allTextContents()).join(' ').replaceAll(server.password, '[redacted]'))
  throw error
} finally {
  if (archive) process.env.PROMPTNEST_PACKAGE = packaged
  await a?.close()
  await b?.close()
  await server?.close()
  await box.clean()
}
