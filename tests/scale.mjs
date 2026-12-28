import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { savePrompt, blankContent } from '../src/domain.mjs'
import { openLocal } from '../desktop/storage.mjs'
import { stageDocuments } from '../src/replica.mjs'
import { launch, sandbox } from './launch.mjs'

const box = await sandbox()
const folder = box.path('profile')
await mkdir(folder)
const db = openLocal(join(folder, 'library.sqlite'), { examples: false })
const docs = Array.from({ length: 10000 }, (_, index) => savePrompt(null, {
  ...blankContent('video'), title: '分镜 ' + index,
  content: '在街道上寻找一家书店，黄昏时窗内亮起了灯。画面使用{{景别}}，在两秒内推进到窗前，保留行人的自然动作。',
  fields: { camera: index === 5544 ? '唯一本地运镜' : '俯拍', duration: '5 秒' },
  tags: ['广告', '分镜'], variables: { 景别: '全景' },
}))
db.commit({ ...db.state, replica: stageDocuments(db.state.replica, docs) })
db.close()
const start = performance.now()
let instance
try {
  instance = await launch(folder)
  const { page } = instance
  await page.getByText('10000', { exact: true }).first().waitFor()
  const loaded = performance.now()
  const search = page.getByLabel('搜索提示词', { exact: true })
  await search.fill('唯一本地运镜')
  await page.getByRole('heading', { name: '分镜 5544', exact: true }).waitFor()
  const found = performance.now()
  assert.equal(await page.locator('.entry').count(), 1)
  await search.fill('街道')
  await page.locator('.entry').nth(59).waitFor()
  const broad = performance.now()
  assert.deepEqual(instance.errors, [])
  console.log('10k SQLite documents, launch and render/unique query/broad query (ms):',
    Math.round(loaded - start), Math.round(found - loaded), Math.round(broad - found))
} finally {
  await instance?.close()
  await box.clean()
}

