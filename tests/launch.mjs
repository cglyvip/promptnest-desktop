import { chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'

const require = createRequire(import.meta.url)
export async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), 'promptnest-qa-'))
  await mkdir('test-results', { recursive: true })
  return {
    path: name => join(root, name),
    async clean() {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
    },
  }
}

export async function launch(profile, fixture = false, env = {}) {
  const packaged = process.env.PROMPTNEST_PACKAGE
  const executablePath = packaged ? resolve(packaged) : require('electron')
  const args = [...(packaged ? [] : [resolve(fixture ? 'tests/fixture.cjs' : '.')]), '--user-data-dir=' + profile, '--remote-debugging-pipe']
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, args, env: { ...process.env, ...env }, headless: false, ignoreDefaultArgs: true, viewport: null, timeout: 16000,
  })
  const errors = []
  try {
    const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 10000 })
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', entry => {
      if (entry.type() === 'error') errors.push(entry.text().slice(0, 320))
    })
    // The initial loading message also uses .blank. Only a loaded library
    // or a real startup error is a terminal state.
    await page.locator('.app, #root > .blank > strong').first().waitFor()
    if (!await page.locator('.app').count()) throw new Error((await page.locator('body').innerText()).slice(0, 300))
    return { page, errors, close: () => context.close() }
  } catch (error) {
    await context.close()
    throw error
  }
}



