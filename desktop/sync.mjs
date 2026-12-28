import { appendRoute, syncUrl, MAX_DOCUMENT_BYTES, PAGE_SIZE } from '../src/domain.mjs'
import { detachReplica, startExchange, exchangeRequest, finishExchange } from '../src/replica.mjs'
import { folderTransport, finishFolder, prepareFolder } from './folder.mjs'
import { davAccount, probeWebdav, webdavTransport } from './webdav.mjs'

async function postChanges(url, secret, body) {
  const response = await fetch(appendRoute(url), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const errors = { 401: '同步密钥有误。', 404: '请核对同步服务地址。', 409: '同步库已变化，请核对服务器和备份。', 413: '同步批次过大。' }
    throw new Error(errors[response.status] ?? '同步服务返回错误 ' + response.status)
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > (MAX_DOCUMENT_BYTES + 1024) * PAGE_SIZE) throw new Error('同步响应过大。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

function syncError(error) {
  if (error?.name === 'TimeoutError') return '同步请求超时。'
  if (['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error?.cause?.code)) {
    return '无法验证服务器的 HTTPS 证书，请检查域名、证书和系统时间。'
  }
  if (error?.code === 'ENOENT') return '同步目录不可用，请检查网盘或共享连接。'
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return '缺少同步目录的读写权限。'
  if (error?.message === 'fetch failed') return '暂时无法连接服务器，请检查地址和网络。'
  if (error instanceof SyntaxError) return '同步数据格式无效，请检查服务或同步文件。'
  return error.message
}

function target(config) {
  if (config.mode === 'local' || config.unverified) return config.previous
  const { mode, folder, url, username } = config
  return { mode, folder, url, username }
}

function switchTarget(state, prior, config) {
  const changed = prior && (prior.mode !== config.mode || prior.url !== config.url ||
    prior.folder !== config.folder || prior.username !== config.username)
  return changed ? { ...state, replica: detachReplica(state.replica) } : state
}

export function synchronizer(db, vault, notify) {
  const folderExchange = folderTransport()
  const davExchange = webdavTransport()
  const lifetime = new AbortController()
  let error = ''
  let busy = false
  let timer
  let closed = false
  let configuring = false
  let paused = false
  function status() {
    const { mode, url, folder, username, unverified = false } = db.config
    const { pending, lastSyncAt } = db.state.replica
    return { mode, url, folder, username, unverified, paused, lastSyncAt: unverified ? null : lastSyncAt,
      busy, error, pending: Object.keys(pending).length }
  }
  function schedule(delay = 900) {
    if (closed || configuring || paused || db.config.mode === 'local' || busy) return
    clearTimeout(timer)
    timer = setTimeout(run, delay)
  }
  function setReplica(replica) {
    db.commit({ ...db.state, replica })
  }
  async function run() {
    if (closed || configuring || busy || db.config.mode === 'local') return
    clearTimeout(timer)
    busy = true
    paused = false
    error = ''
    notify()
    try {
      if (db.config.mode === 'webdav' && db.config.unverified) {
        // Don't detach from the previous target until the chosen parent passes
        // the read-only probe. Include edits made while the probe was running.
        const { previous, unverified, ...account } = db.config
        await probeWebdav(account, vault, lifetime.signal)
        if (closed) return
        db.commit(switchTarget(db.state, previous, account), account)
      }
      const { mode, folder, url, encrypted } = db.config
      const secret = mode === 'server' ? vault.decryptString(Buffer.from(encrypted, 'base64')) : null
      let more
      do {
        const initial = startExchange(db.state.replica)
        if (initial !== db.state.replica) setReplica(initial)
        if (mode === 'folder' || mode === 'webdav') {
          const result = mode === 'folder' ? await folderExchange(folder, initial)
            : await davExchange(db.config, vault, initial, lifetime.signal)
          if (closed) return
          setReplica(finishFolder(db.state.replica, result))
          more = false
        } else if (mode === 'server') {
          const result = await postChanges(url, secret, exchangeRequest(initial))
          if (closed) return
          setReplica(finishExchange(db.state.replica, result))
          more = result.more
        } else throw new Error('同步方式无效，请重新配置。')
      } while (more || Object.keys(db.state.replica.pending).length)
    } catch (cause) {
      error = syncError(cause)
      if (db.config.unverified && !cause.retryable && cause.name !== 'TimeoutError') paused = true
    } finally {
      busy = false
      if (!closed) {
        notify()
        schedule(db.config.mode === 'webdav' ? 60000 : error ? 30000 : 15000)
      }
    }
  }

  async function checkWebdav(settings) {
    const account = davAccount(settings, db.config, vault)
    try { await probeWebdav(account, vault, lifetime.signal) }
    catch (cause) {
      if (cause.unavailable) throw cause
      throw new Error(syncError(cause))
    }
    return account
  }

  async function configure(settings) {
    if (closed || configuring || busy) throw new Error('正在同步，请稍后更改连接。')
    // A slow directory probe must not race the old connection's scheduled run.
    configuring = true
    clearTimeout(timer)
    try {
      await applySettings(settings)
    } finally {
      configuring = false
      schedule(db.config.unverified ? 60000 : 10)
    }
  }

  async function applySettings(settings) {
    const { mode } = settings
    const before = db.config
    let config = { mode }
    const prior = target(before)
    if (mode === 'local') {
      config = { mode, previous: prior }
    } else {
      if (mode === 'folder') {
        await prepareFolder(settings.folder)
        config.folder = settings.folder
      } else if (mode === 'webdav') {
        config = settings.offline === true
          ? { ...davAccount(settings, before, vault), unverified: true, previous: prior }
          : await checkWebdav(settings)
      } else if (mode === 'server') {
        config.url = syncUrl(settings.url)
        if (!vault.isEncryptionAvailable()) throw new Error('系统凭据保护功能不可用。')
        const secret = settings.secret?.trim()
        if (!secret && before.mode === 'server' && before.url === config.url && before.encrypted) config.encrypted = before.encrypted
        else {
          if (!secret || secret.length < 24 || !/^[\x21-\x7e]+$/.test(secret)) throw new Error('请输入至少 24 位、无空格的同步密钥。')
          config.encrypted = vault.encryptString(secret).toString('base64')
        }
      } else throw new Error('请选择同步方式。')
    }
    if (busy || before !== db.config || closed) throw new Error('同步设置已变化，请重试。')
    const state = mode === 'local' || config.unverified ? db.state : switchTarget(db.state, prior, config)
    db.commit(state, config)
    paused = false
    error = ''
    notify()
  }

  async function testWebdav(settings) {
    await checkWebdav(settings)
    return true
  }
  return { run, configure, testWebdav, status, schedule, close() { closed = true; clearTimeout(timer); lifetime.abort() } }
}

