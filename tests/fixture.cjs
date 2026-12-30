const { app, clipboard, dialog } = require('electron')
const { join } = require('node:path')
const { writeFileSync } = require('node:fs')

// Keep tests isolated from system clipboard contents and native picker windows.
const root = app.commandLine.getSwitchValue('user-data-dir')
clipboard.writeText = text => writeFileSync(join(root, 'clipboard.txt'), text)
dialog.showSaveDialog = async (_win, options) => ({ canceled: false, filePath: join(root, 'export.' + options.filters[0].extensions[0]) })
let openCalls = 0
dialog.showOpenDialog = async (_win, options) => {
  if (process.env.PROMPTNEST_TEST_ASSET_PACK && options?.filters?.some(filter => filter.extensions?.includes('pnas'))) {
    return { canceled: false, filePaths: [process.env.PROMPTNEST_TEST_ASSET_PACK] }
  }
  openCalls++
  return { canceled: false, filePaths: [process.env.PROMPTNEST_TEST_DRIVE || join(root, 'drive')] }
}

// Test only: send the client's actual HTTP request over a local named pipe.
// No network endpoint or fixture code is shipped in the Windows builds.
const socketPath = process.env.PROMPTNEST_TEST_PIPE
if (socketPath && process.env.PROMPTNEST_TEST_CA) {
  // Use the built-in fetch and real TLS. The temporary certificate is only
  // trusted by this disposable profile and the connection stays on this pipe.
  const { Agent, setGlobalDispatcher } = require('undici')
  const ca = require('node:fs').readFileSync(process.env.PROMPTNEST_TEST_CA)
  setGlobalDispatcher(new Agent({ connect: { socketPath, ca } }))
  if (process.env.PROMPTNEST_TEST_FLASH === '1') {
    // Divert the pinned API host and the separate public asset transport to
    // this test's pipe. Fail closed for every unrecognized destination.
    const fetchTLS = globalThis.fetch
    globalThis.fetch = (url, options) => {
      const target = new URL(url)
      if (target.origin === 'https://apihub.agnes-ai.com') target.hostname = 'promptnest.test'
      if (target.origin !== 'https://promptnest.test') throw new Error('Unexpected API origin')
      return fetchTLS(target.href, options)
    }
    const https = require('node:https')
    const request = https.request
    https.request = (url, options, callback) => {
      if (url.origin !== 'https://203.0.113.9') throw new Error('Unexpected asset origin')
      const target = new URL(url)
      target.hostname = 'promptnest.test'
      return request(target, { signal: options.signal, socketPath, ca, agent: false }, callback)
    }
    // A test confirmation dialog must never see a real relay configuration.
    const os = require('node:os')
    os.homedir = () => join(root, 'empty-test-home')
    require('node:module').syncBuiltinESMExports()
  }
} else if (socketPath) {
  const { request } = require('node:http')
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
    if (new URL(url).origin !== 'https://promptnest.test') throw new Error('Unexpected test service URL')
    const req = request({
      socketPath, path: new URL(url).pathname, method: options.method, headers: options.headers,
      signal: options.signal, agent: false,
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve(new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), { status: response.statusCode })))
    })
    req.on('error', reject)
    req.end(options.body)
  })
}
// This isolated profile simulates the observed connect failure, before any
// requests reach the server. Its next launch uses the real TLS fixture.
if (socketPath && process.env.PROMPTNEST_TEST_TIMEOUT === '1') {
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ETIMEDOUT' }) })
  }
}
// Electron's development launcher also imports this entry as a module.
// Only the disposable TLS fixture can select a packaged archive.
const archive = socketPath && process.env.PROMPTNEST_TEST_CA && process.env.PROMPTNEST_TEST_ASAR
require(archive || '../desktop/main.cjs')


