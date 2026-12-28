import assert from 'node:assert/strict'
import { sandbox, launch } from './launch.mjs'
const box = await sandbox()
const instance = await launch(box.path('layout'))
const { page, errors } = instance
try {
  for (const [width, height] of [[1400, 875], [960, 640]]) {
    await page.setViewportSize({width,height})
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: 'test-results/home-' + width + '.png' })
    const measurements = await page.evaluate(() => {
      return ['.detail','.detail-scroll','.sidebar','.list','.entry-main','.spec','.tabs','.detail-foot','.app'].map(selector => {
        const el = document.querySelector(selector)
        return [selector, el.offsetWidth, el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]
      })
    })
    assert.ok(measurements.every(row => row[2] === 0), JSON.stringify(measurements))
    console.log(width, height, 'no horizontal overflow')
    if (width === 1400) {
      await page.locator('button.nav-item[title="视频生成"]').click()
      await page.getByRole('heading', { level: 1, name: '产品广告短片分镜' }).waitFor()
      await page.screenshot({ path: 'test-results/video.png' })
      await page.locator('.tabs button').filter({ hasText: '填写变量' }).click()
      await page.screenshot({ path: 'test-results/variables.png' })
      await page.locator('button.nav-item[title="全部提示词"]').click()
    }
  }
  await page.getByRole('button', { name: '新建提示词', exact: true }).click()
  await page.screenshot({ path: 'test-results/new.png' })
  assert.deepEqual(errors, [])
} finally {
  await instance.close()
  await box.clean()
}
