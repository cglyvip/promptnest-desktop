import { createServer, request } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Disposable protocol fixture. Serve actual XML and immutable files via HTTP.
export async function davServer(tcp = false, tls = null) {
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\promptnest-' + randomUUID() : join(tmpdir(), randomUUID() + '.sock')
  const username = 'demo'
  const password = randomBytes(22).toString('hex')
  const expected = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  const files = new Map()
  const calls = []
  const state = { files, calls, username, password, socketPath, created: false, failed: 0, truncate: {} }
  const root = '/dav/' + encodeURIComponent('我的文档') + '/'
  const dir = root + 'PromptNest.library/'
  function row(path, collection) {
    return '<D:response><D:href>' + path + '</D:href><D:propstat><D:prop><D:resourcetype>' +
      (collection ? '<D:collection/>' : '') + '</D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'
  }
  const serve = tls ? handler => createSecureServer(tls, handler) : createServer
  const server = serve(async (req, res) => {
    const chunks = []
    for await (const piece of req) chunks.push(piece)
    const body = Buffer.concat(chunks).toString()
    const { url, method, headers } = req
    const reply = (code, data = '') => {
      if ((code === 207 || code === 200) && state.truncate[method] > 0) {
        // Send valid headers, then close the connection partway through a read.
        state.truncate[method]--
        const bytes = Buffer.from(data)
        res.writeHead(code, { 'Content-Length': bytes.length, Connection: 'close' })
        return res.end(bytes.subarray(0, Math.floor(bytes.length / 2)))
      }
      res.writeHead(code)
      res.end(data)
    }
    calls.push(method)
    if (tls && (!req.socket.encrypted || req.socket.servername !== 'promptnest.test')) return reply(400)
    if (headers.authorization !== expected) return reply(401)
    if (state.failed) return reply(state.failed)
    if (method === 'MKCOL' && url === dir) {
      if (state.created) return reply(405)
      state.created = true
      return reply(201)
    }
    if (method === 'PROPFIND') {
      if (url !== root && (url !== dir || !state.created)) return reply(404)
      if (headers.depth !== (url === root ? '0' : '1') || !body.includes('resourcetype')) return reply(400)
      const items = url === dir ? [...files.keys()].map(name => row(dir + name, false)).join('') : ''
      return reply(207, '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">' + row(url, true) + items + '</D:multistatus>')
    }
    const name = url.slice(dir.length)
    if (!state.created || !url.startsWith(dir) || !/^[a-f0-9-]{36}\.json$/.test(name)) return reply(404)
    if (method === 'GET') return files.has(name) ? reply(200, files.get(name)) : reply(404)
    if (method === 'PUT') {
      if (headers['if-none-match'] !== '*') return reply(400)
      if (files.has(name)) return reply(412)
      if (state.denyWrite) return reply(403)
      files.set(name, body)
      if (state.dropAck) { state.dropAck = false; return reply(503) }
      return reply(201)
    }
    return reply(405)
  })
  if (tcp) server.listen(0, '127.0.0.1')
  else server.listen(socketPath)
  await once(server, 'listening')
  state.url = (tcp ? 'http://127.0.0.1:' + server.address().port : 'https://promptnest.test') + root
  state.close = () => new Promise(resolve => server.close(resolve))
  state.fetch = (url, opts) => new Promise((resolve, reject) => {
    if (!url.startsWith(state.url) || opts.redirect !== 'manual') return reject(new Error('Unexpected test request'))
    const req = request({ socketPath, method: opts.method, path: new URL(url).pathname, headers: opts.headers, agent: false }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
  return state
}
