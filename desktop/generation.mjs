import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { localRelay, publishFiles } from './relay.mjs'
import { credentialProvider } from './credentials.mjs'
import { kinds, mediaTypes } from '../src/providers.mjs'
import { client, profile, prepare, describe, ModelError } from './inference.mjs'

function publicConfig(config) {
  const { encrypted, ...fields } = config
  return { ...fields, hasKey: Boolean(encrypted) }
}
function binding(config) {
  const { credentialId, credentialLabel, site } = config
  return credentialId ? { credentialId, credentialLabel, site } : {}
}
const uncertain = '未取得完整结果，服务商仍可能计费。请先核对平台记录，软件不会重新提交。'
const interrupted = '查询已中断。可继续查询已有任务，不会重新提交。'
const streamStopped = '已停止本机等待，服务商可能仍在生成和计费。'

// This file is independent of library.sqlite. No sync, export or import code
// opens it. The remote ID is committed before polling or fetching a result.
export function generation(filename, vault, notify, { interval, maxPoll, download, relay = localRelay() } = {}) {
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS profiles(kind TEXT PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, summary TEXT NOT NULL, request TEXT NOT NULL, result TEXT, media BLOB)')
  const credentials = credentialProvider(db, vault)
  const active = new Map()
  const drafts = new Map()
  let closed = false
  function checkKind(kind) {
    if (!Object.hasOwn(kinds, kind)) throw new Error('未知的接口类型。')
  }
  function saved(kind, credentialId) {
    checkKind(kind)
    const row = db.prepare('SELECT value FROM profiles WHERE kind=?').get(kind)
    return row && credentials.resolve(JSON.parse(row.value), credentialId)
  }
  function configList() {
    return Object.fromEntries(db.prepare('SELECT * FROM profiles').all()
      .map(row => [row.kind, publicConfig(credentials.resolve(JSON.parse(row.value)))]))
  }
  function history(offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效页码。')
    return db.prepare('SELECT summary FROM jobs ORDER BY rowid DESC LIMIT 30 OFFSET ?').all(offset).map(r => JSON.parse(r.summary))
  }
  function detail(id) {
    const row = db.prepare('SELECT summary, request, result FROM jobs WHERE id=?').get(id)
    if (!row) throw new Error('本机找不到该生成记录。')
    return { ...JSON.parse(row.summary), request: JSON.parse(row.request),
      text: drafts.has(id) ? drafts.get(id) : row.result }
  }
  function asset(id) {
    const { ext } = detail(id)
    if (!Object.hasOwn(mediaTypes, ext)) throw new Error('本机尚无可用的媒体文件。')
    return { ext, bytes: db.prepare('SELECT media FROM jobs WHERE id=?').get(id).media }
  }
  function update(job, changes) {
    if (closed) return
    const summary = { ...job, ...changes }
    db.prepare('UPDATE jobs SET summary=? WHERE id=?').run(JSON.stringify(summary), job.id)
    Object.assign(job, changes)
    notify(job.id)
  }
  for (const row of db.prepare('SELECT summary, result FROM jobs').all()) {
    const job = JSON.parse(row.summary)
    if (job.state === 'uploading') {
      update(job, { state: 'failed', error: '中转中断，部分素材可能已上传，未提交视频生成。' })
    } else if (['sending', 'running'].includes(job.state)) {
      update(job, { state: job.remote ? 'paused' : 'unknown', error: job.remote ? interrupted :
        uncertain + (row.result ? '已收下的部分文字保存在本机。' : '') })
    }
  }
  function ensureIdle() {
    if (active.size) throw new Error('已有任务正在处理，请等待完成或先停止等待。')
  }
  function start(job, config, spec, frames, relayRevision) {
    const agnes = config.protocol === 'agnes'
    const delay = interval ?? (agnes ? 2000 : 5000)
    const limit = maxPoll ?? (agnes ? 600 : 240)
    const controller = new AbortController()
    active.set(job.id, controller)
    const signal = controller.signal
    let activeConfig = config
    async function run(spec, frames) {
      let attempts = 0
      while (true) {
        const api = client(activeConfig, vault, signal, download)
        try {
          return await api.run(spec, frames, job.remote, (remote, taskId) =>
            update(job, { remote, ...(taskId ? { taskId } : {}), state: 'running' }), job.taskId)
        } catch (error) {
          const ids = activeConfig.credentialIds || []
          const rejectedKey = [401, 429].includes(error.statusCode)
          if (!rejectedKey || job.remote || !['agnes', 'agnesImage'].includes(activeConfig.protocol) || attempts + 1 >= ids.length) {
            throw error
          }
          activeConfig = credentials.request(activeConfig)
          attempts++
          update(job, { ...binding(activeConfig), state: 'sending', error: '当前 key 被拒绝或限流，正在轮换到下一个已选 key。' })
        }
      }
    }
    async function work() {
      try {
        if (job.state === 'uploading') {
          frames = await publishFiles(frames, relay, relayRevision, signal)
          signal.throwIfAborted()
          update(job, { state: 'sending' })
        }
        for (let i = 0; i < limit; i++) {
          const result = await run(spec, frames)
          frames = null
          if (closed) return
          if (!result.pending) {
            const summary = { ...job, state: 'done', ext: result.ext, error: '', progress: 100, length: result.bytes?.length }
            db.prepare('UPDATE jobs SET summary=?, result=?, media=? WHERE id=?')
              .run(JSON.stringify(summary), result.text ?? null, result.bytes ?? null, job.id)
            notify(job.id)
            return
          }
          if (job.progress !== result.progress) update(job, { state: 'running', progress: result.progress })
          await wait(delay, undefined, { signal })
        }
        throw new ModelError('本轮等待已结束。')
      } catch (err) {
        if (closed) return
        if (job.state === 'uploading') {
          update(job, { state: 'failed', error: (signal.aborted ? '已停止中转。' : '素材中转失败，请检查中转配置、Python、SSH 与网络。') +
            '部分素材可能已上传，未提交视频生成。' })
          return
        }
        const failed = err.taskFailed || (err.terminal && !job.remote)
        const reason = signal.aborted ? '已停止本机等待，服务商可能仍在生成和计费。' : describe(err)
        update(job, {
          state: failed ? 'failed' : job.remote ? 'paused' : 'unknown',
          error: reason + (failed ? '' : job.remote ? '可继续查询原任务。' : signal.aborted ? '请先核对平台记录。' : uncertain),
        })
      } finally { active.delete(job.id) }
    }
    work().catch(() => {
      if (!closed) notify(job.id, '生成状态无法存盘，请检查磁盘并核对平台记录。')
    })
    return job.id
  }
  async function stream(job, config, spec, frames) {
    const controller = new AbortController()
    active.set(job.id, controller)
    const signal = controller.signal
    let text = ''
    let lastSaved = 0
    const persist = () => db.prepare('UPDATE jobs SET result=? WHERE id=?').run(text, job.id)
    const onDelta = delta => {
      if (closed || signal.aborted) return
      text += delta
      drafts.set(job.id, text)
      if (Date.now() - lastSaved >= 500) { lastSaved = Date.now(); persist() }
      notify(job.id)
    }
    try {
      update(job, { state: 'running' })
      const api = client(config, vault, signal, download)
      const complete = await api.stream(spec, frames, onDelta)
      if (closed) return
      const summary = { ...job, state: 'done', error: '', progress: 100 }
      db.prepare('UPDATE jobs SET summary=?, result=? WHERE id=?').run(JSON.stringify(summary), complete, job.id)
      drafts.delete(job.id)
      notify(job.id)
    } catch (err) {
      if (closed) return
      if (text) persist()
      const failed = !signal.aborted && err.terminal === true
      const reason = signal.aborted ? streamStopped : describe(err)
      update(job, { state: failed ? 'failed' : 'unknown', error: reason + (text ? '已收下的部分文字保存在本机。' : '') +
        (failed ? '' : signal.aborted ? '请先核对平台记录。' : uncertain) })
    } finally { active.delete(job.id) }
  }
  return {
    configList, history, detail, asset,
    importPreset: credentials.importPreset,
    presets: credentials.presetList,
    exportPresets: credentials.exportPresets,
    savePreset(input) {
      ensureIdle()
      credentials.savePreset(input, saved(input.kind))
      return configList()
    },
    usePreset(id) {
      ensureIdle()
      credentials.usePreset(id)
      return configList()
    },
    removePreset(id) {
      ensureIdle()
      credentials.removePreset(id)
      return configList()
    },
    relayInfo: () => relay.info(),
    credentials: credentials.list,
    addCredential(input) {
      ensureIdle()
      return credentials.add(input)
    },
    removeCredential(id) {
      ensureIdle()
      return credentials.remove(id)
    },
    save(input) {
      ensureIdle()
      credentials.save(input, saved(input.kind))
      return configList()
    },
    clear(kind) {
      ensureIdle()
      checkKind(kind)
      db.prepare('DELETE FROM profiles WHERE kind=?').run(kind)
      return configList()
    },
    async models(input) {
      if (['agnes', 'agnesImage'].includes(input.protocol)) throw new Error('Agnes Flash 使用预设模型，无需读取列表。')
      const config = profile({ ...input, model: 'list' }, saved(input.kind), vault)
      try { return await client(config, vault, new AbortController().signal).models() }
      catch (error) { throw new Error(describe(error)) }
    },
    submit(input) {
      ensureIdle()
      const current = saved(input.kind)
      if (!current || input.revision !== current.revision) throw new Error('接口配置已变化，请重新打开并确认。')
      const config = credentials.request(current)
      const spec = prepare(config, input)
      const { kind, model, base, protocol, path } = config
      if (spec.localCount && !input.relayRevision) throw new Error('请先确认中转本机素材。')
      const job = {
        id: randomUUID(), kind, model, base, protocol, path, ...binding(config), state: spec.localCount ? 'uploading' : 'sending',
        ...(spec.stream ? { stream: true } : {}),
        ...(spec.schema ? { structured: true } : {}),
        title: String(input.title || '自由创作').slice(0, 150), at: Date.now(),
        source: String(input.source || '').slice(0, 200),
      }
      db.prepare('INSERT INTO jobs(id,summary,request) VALUES(?,?,?)').run(job.id, JSON.stringify(job), JSON.stringify(spec))
      const { first, last, images, audios, attachments } = input
      const payload = { first, last, images, audios, attachments }
      if (spec.stream) {
        stream(job, config, spec, payload).catch(() => {
          if (!closed) notify(job.id, '生成状态无法存盘，请检查磁盘并核对平台记录。')
        })
        return job.id
      }
      return start(job, config, spec, payload, input.relayRevision)
    },
    stop(id) {
      const controller = active.get(id)
      if (!controller) throw new Error('任务已停止，请查看最新状态。')
      controller.abort()
    },
    resume(id, revision) {
      ensureIdle()
      const { request, text, ...job } = detail(id)
      const config = saved(job.kind, job.credentialId)
      if (!job.remote || job.state !== 'paused') throw new Error('当前记录没有可继续查询的任务。')
      if (!config || config.revision !== revision || ['base', 'model', 'protocol', 'path'].some(key => config[key] !== job[key])) {
        throw new Error('请先在接口设置中恢复该任务的地址、协议和模型。')
      }
      if (job.credentialId && config.credentialId !== job.credentialId) {
        throw new Error('请先在接口设置中恢复该任务原来的站点凭证。')
      }
      // Pre-0.7 tasks did not store a credential ID. Pin the first explicit resume.
      update(job, { ...binding(config), state: 'running', error: '' })
      return start(job, config, request, null)
    },
    remove(id) {
      if (active.has(id)) throw new Error('请先停止等待。')
      drafts.delete(id)
      db.prepare('DELETE FROM jobs WHERE id=?').run(id)
      notify(id)
    },
    close() {
      if (closed) return
      closed = true
      for (const controller of active.values()) controller.abort()
      for (const [id, text] of drafts) {
        try { db.prepare('UPDATE jobs SET result=? WHERE id=?').run(text, id) } catch {}
      }
      drafts.clear()
      db.close()
    },
  }
}
