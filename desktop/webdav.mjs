import sax from 'sax'
import { setTimeout as delay } from 'node:timers/promises'
import { MAX_DOCUMENT_BYTES, syncUrl } from '../src/domain.mjs'
import { collectionTransport, createCommit, directoryName, filePattern, parseCommit } from './folder.mjs'

const propfind = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
const maxListing = 16 * 1024 * 1024
const maxCommit = MAX_DOCUMENT_BYTES + 1024
const invalidListing = 'WebDAV 目录响应无效。请填写 WebDAV 目录地址，并确认支持 PROPFIND。'

const connectTimeouts = ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']
const responseTimeouts = ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']
const interruptions = ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_RES_CONTENT_LENGTH_MISMATCH']
const transient = [...connectTimeouts, ...responseTimeouts, ...interruptions, 'EAI_AGAIN']
const unreachable = [...transient, 'ECONNREFUSED', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']

function connectionError(url, code) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
  const server = local ? '本机回环地址' : 'WebDAV 服务器'
  let message
  if (connectTimeouts.includes(code)) message = '连接' + server + '超时，尚未收到 HTTP 响应。'
  else if (code === 'ECONNREFUSED') message = server + '拒绝连接，请核对端口和服务状态。'
  else if (['EAI_AGAIN', 'ENOTFOUND'].includes(code)) message = '无法解析 WebDAV 域名，请核对地址和网络。'
  else if (code === 'TimeoutError' || responseTimeouts.includes(code)) message = server + '响应超时。'
  else if (interruptions.includes(code)) message = '与' + server + '的连接中断。'
  else message = '暂时无法访问' + server + '，请检查网络。'
  return Object.assign(new Error(message), { unavailable: true, retryable: true })
}

// Both attempts share one deadline. Only retry reads: the outbox reconciles
// interrupted writes with the next listing before deciding what to send.
async function davRequest(url, options, accepted) {
  const readOnly = ['GET', 'PROPFIND'].includes(options.method)
  for (let attempt = 0; ; attempt++) {
    let response
    try {
      if (attempt) await delay(400, undefined, { signal: options.signal })
      response = await fetch(url, options)
      if (!accepted.includes(response.status)) {
        await response.body?.cancel()
        throw httpError(response.status)
      }
      if (!readOnly || response.status === 404) {
        await response.body?.cancel()
        return null
      }
      // fetch resolves at the headers. A dropped body must discard partial
      // data and retry the entire read, including a PUT's verification GET.
      return await textBody(response, options.method === 'GET' ? maxCommit : maxListing)
    } catch (cause) {
      if (cause.name === 'TimeoutError' || options.signal.reason?.name === 'TimeoutError') {
        throw connectionError(url, 'TimeoutError')
      }
      const code = cause.cause?.code ?? cause.code
      if (!unreachable.includes(code)) throw cause
      if (!readOnly || attempt || !transient.includes(code) || options.signal.aborted) {
        throw connectionError(url, response && connectTimeouts.includes(code) ? 'TimeoutError' : code)
      }
    }
  }
}

function davUrl(input) {
  const url = syncUrl(input)
  // A trailing empty query or fragment also breaks path concatenation.
  const invalid = '请填写完整的 WebDAV 目录地址，不要包含查询参数或片段。'
  if (/[?#]/.test(url) || /[\x00-\x1f\\]/.test(input.trim())) throw new Error(invalid)
  let path
  try { path = decodeURIComponent(new URL(url).pathname) } catch { throw new Error(invalid) }
  if (path.endsWith('/' + directoryName)) throw new Error('请填写 PromptNest.library 所在的父目录，应用会自动打开这个子目录。')
  return url
}

export function davAccount(settings, saved, vault) {
  const url = davUrl(settings.url)
  const username = typeof settings.username === 'string' ? settings.username.trim() : ''
  if (!username || username.length > 320 || /[:\x00-\x1f\x7f]/.test(username)) throw new Error('请填写有效的 WebDAV 用户名，不能含冒号。')
  if (!vault.isEncryptionAvailable()) throw new Error('系统凭据保护功能不可用。')
  let encrypted
  if (!settings.password && saved.mode === 'webdav' && saved.url === url && saved.username === username && saved.encrypted) {
    encrypted = saved.encrypted
  } else {
    const password = settings.password
    if (typeof password !== 'string' || !password.trim() || password.length > 4096 || /[\r\n\0]/.test(password)) {
      throw new Error('请填写 WebDAV 密码或应用专用密码。更改地址或用户名后需重新填写。')
    }
    encrypted = vault.encryptString(password).toString('base64')
  }
  return { mode: 'webdav', url, username, encrypted }
}

function httpError(status) {
  const messages = {
    401: '用户名或密码错误，请核对应用专用密码。', 403: '无权访问，请检查目录的读写权限。',
    404: '找不到目录或同步文件，请检查地址。', 405: '当前地址不支持所需的 WebDAV 操作。',
    409: '父目录不存在或目录冲突，请选择已有目录。', 413: '服务端限制了单个文件的大小。',
    423: '文件正被锁定，请稍后重试。', 429: '请求过于频繁，请稍后重试。', 507: '网盘剩余空间不足。',
  }
  const message = status >= 300 && status < 400 ? '地址发生跳转，请直接填写最终的 WebDAV 目录地址。'
    : messages[status] ?? '服务暂时不可用，请检查地址和网络。'
  return Object.assign(new Error('WebDAV ' + status + ' · ' + message), {
    retryable: [408, 423, 429].includes(status) || status >= 500,
  })
}

// Only read direct DAV:response/href elements. Never follow a server-supplied
// href as a request target, including absolute URLs from reverse proxies.
export function parseListing(xml, address) {
  const base = new URL(address)
  const directory = decodeURIComponent(base.pathname).replace(/\/+$/, '') + '/'
  const ids = new Set()
  let self = false
  const stack = []
  let row
  let propstat
  const parser = sax.parser(true, { xmlns: true, strictEntities: true })
  function invalid() { throw new Error(invalidListing) }
  parser.ondoctype = invalid
  parser.onerror = invalid
  parser.onopentag = node => {
    const name = node.uri === 'DAV:' ? node.local : ''
    stack.push(name)
    if ((stack.length === 1 && name !== 'multistatus') || stack.length > 64) invalid()
    if (stack.length === 2 && name === 'response') row = { href: '', status: '', collection: false }
    if (row && stack.length === 3 && name === 'propstat') propstat = { status: '', resource: false, collection: false }
    if (propstat && name === 'resourcetype' && stack.at(-2) === 'prop') propstat.resource = true
    if (propstat?.resource && name === 'collection' && stack.at(-2) === 'resourcetype') propstat.collection = true
  }
  parser.ontext = parser.oncdata = text => {
    if (propstat && stack.length === 4 && stack[3] === 'status') propstat.status += text
    if (!row || stack.length !== 3) return
    if (stack[2] === 'href') row.href += text
    if (stack[2] === 'status') row.status += text
  }
  parser.onclosetag = () => {
    if (propstat && stack.length === 3) {
      if (propstat.resource) {
        if (propstat.status && !/^HTTP\/\S+\s+2\d\d\b/.test(propstat.status.trim())) invalid()
        if (propstat.collection) row.collection = true
      }
      propstat = null
    }
    if (row && stack.length === 2) {
      if (!row.href.trim() || (row.status && !/^HTTP\/\S+\s+2\d\d\b/.test(row.status.trim()))) invalid()
      let target, path
      try {
        target = new URL(row.href.trim(), base)
        path = decodeURIComponent(target.pathname)
      } catch { invalid() }
      if (target.origin !== base.origin || target.username || target.password || target.search || target.hash) invalid()
      if (path.replace(/\/+$/, '') + '/' === directory) {
        if (!row.collection) invalid()
        self = true
      } else if (path.startsWith(directory) && !row.collection) {
        const match = filePattern.exec(path.slice(directory.length))
        if (match) ids.add(match[1])
      }
      row = null
    }
    stack.pop()
  }
  try { parser.write(xml).close() } catch { invalid() }
  if (!self || stack.length) invalid()
  return ids
}

async function textBody(response, limit) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length
    if (bytes > limit) throw new Error('WebDAV 响应过大，已保留本机记录。')
    chunks.push(chunk)
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
  catch { throw new Error('WebDAV 返回的内容不是有效的 UTF-8 数据，已保留本机记录。') }
}

function client(account, vault, signal) {
  let password
  try { password = vault.decryptString(Buffer.from(account.encrypted, 'base64')) }
  catch { throw new Error('无法读取本机保存的 WebDAV 密码，请重新输入并保存。') }
  const authorization = 'Basic ' + Buffer.from(account.username + ':' + password, 'utf8').toString('base64')
  const parent = davUrl(account.url) + '/'
  const directory = parent + directoryName + '/'
  async function request(url, method, accepted, headers = {}, body) {
    const timeout = AbortSignal.timeout(20000)
    return davRequest(url, {
      method, headers: { Authorization: authorization, 'Cache-Control': 'no-cache', ...headers }, body,
      redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }, accepted)
  }
  async function list(url, depth, missing = false) {
    const xml = await request(url, 'PROPFIND', missing ? [207, 404] : [207],
      { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, propfind)
    return xml === null ? null : parseListing(xml, url)
  }
  async function read(id) {
    if (!filePattern.test(id + '.json')) throw new Error('WebDAV 同步操作编号无效。')
    const text = await request(directory + id + '.json', 'GET', [200])
    return parseCommit(text, id)
  }
  async function write(change, ids) {
    const commit = createCommit(change)
    const content = JSON.stringify(commit)
    if (!ids.has(commit.opId)) {
      await request(directory + commit.opId + '.json', 'PUT', [200, 201, 204, 412],
        { 'Content-Type': 'application/json; charset=utf-8', 'If-None-Match': '*' }, content)
    }
    // Verify both new writes and previously accepted requests on retry.
    const stored = await read(commit.opId)
    if (JSON.stringify(stored) !== content) throw new Error('WebDAV 中已有内容不同的同名记录，已保留本地修改。')
    return stored
  }
  return {
    async probe() { await list(parent, 0) },
    async open(replica) {
      let ids = await list(directory, 1, true)
      if (!ids) {
        if (Object.values(replica.known).some(entry => entry.tip)) throw new Error('WebDAV 资料库已移走或暂时不可用，已保留本地修改。')
        await request(directory, 'MKCOL', [201, 405])
        ids = await list(directory, 1)
      }
      return { path: JSON.stringify([directory, account.username]), ids, read, write: change => write(change, ids) }
    },
  }
}

export async function probeWebdav(account, vault, signal) {
  await client(account, vault, signal).probe()
}

export function webdavTransport() {
  const exchange = collectionTransport()
  return async (account, vault, replica, signal) => {
    const collection = await client(account, vault, signal).open(replica)
    return exchange(collection, replica)
  }
}
