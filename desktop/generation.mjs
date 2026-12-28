import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { kinds, mediaTypes } from '../src/providers.mjs'
import { client, profile, prepare, describe, ModelError } from './inference.mjs'

function publicConfig(config) {
  const { encrypted, ...fields } = config
  return { ...fields, hasKey: Boolean(encrypted) }
}
const uncertain = '未取得完整结果，服务商仍可能计费。请先核对平台记录，软件不会重新提交。'
const interrupted = '查询已中断。可继续查询已有任务，不会重新提交。'

// This file is independent of library.sqlite. No sync, export or import code
// opens it. The remote ID is committed before polling or fetching a result.
export function generation(filename, vault, notify, { interval = 5000, maxPoll = 240, download } = {}) {
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS profiles(kind TEXT PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, summary TEXT NOT NULL, request TEXT NOT NULL, result TEXT, media BLOB)')
  const active = new Map()
  let closed = false
  function checkKind(kind) {
    if (!Object.hasOwn(kinds, kind)) throw new Error('未知的接口类型。')
  }
  function saved(kind) {
    checkKind(kind)
    const row = db.prepare('SELECT value FROM profiles WHERE kind=?').get(kind)
    return row && JSON.parse(row.value)
  }
  function configList() {
    return Object.fromEntries(db.prepare('SELECT * FROM profiles').all().map(row => [row.kind, publicConfig(JSON.parse(row.value))]))
  }
  function history(offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('无效页码。')
    return db.prepare('SELECT summary FROM jobs ORDER BY rowid DESC LIMIT 30 OFFSET ?').all(offset).map(r => JSON.parse(r.summary))
  }
  function detail(id) {
    const row = db.prepare('SELECT summary, request, result FROM jobs WHERE id=?').get(id)
    if (!row) throw new Error('本机找不到该生成记录。')
    return { ...JSON.parse(row.summary), request: JSON.parse(row.request), text: row.result }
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
  for (const row of db.prepare('SELECT summary FROM jobs').all()) {
    const job = JSON.parse(row.summary)
    if (['sending', 'running'].includes(job.state)) {
      update(job, { state: job.remote ? 'paused' : 'unknown', error: job.remote ? interrupted : uncertain })
    }
  }
  function ensureIdle() {
    if (active.size) throw new Error('已有任务正在处理，请等待完成或先停止等待。')
  }
  function start(job, config, spec, frames) {
    const controller = new AbortController()
    active.set(job.id, controller)
    const signal = controller.signal
    async function work() {
      try {
        const api = client(config, vault, signal, download)
        for (let i = 0; i < maxPoll; i++) {
          const result = await api.run(spec, frames, job.remote, remote => update(job, { remote, state: 'running' }))
          frames = null
          if (closed) return
          if (!result.pending) {
            const summary = { ...job, state: 'done', ext: result.ext, error: '', progress: 100, length: result.bytes?.length }
            db.prepare('UPDATE jobs SET summary=?, result=?, media=? WHERE id=?')
              .run(JSON.stringify(summary), result.text ?? null, result.bytes ?? null, job.id)
            notify(job.id)
            return
          }
          update(job, { state: 'running', progress: result.progress })
          await wait(interval, undefined, { signal })
        }
        throw new ModelError('本轮等待已结束。')
      } catch (err) {
        if (closed) return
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
  return {
    configList, history, detail, asset,
    save(input) {
      ensureIdle()
      const config = profile(input, saved(input.kind), vault)
      const value = { ...config, revision: randomUUID() }
      db.prepare('INSERT OR REPLACE INTO profiles VALUES(?,?)').run(input.kind, JSON.stringify(value))
      return configList()
    },
    clear(kind) {
      ensureIdle()
      checkKind(kind)
      db.prepare('DELETE FROM profiles WHERE kind=?').run(kind)
      return configList()
    },
    async models(input) {
      const config = profile({ ...input, model: 'list' }, saved(input.kind), vault)
      try { return await client(config, vault, new AbortController().signal).models() }
      catch (error) { throw new Error(describe(error)) }
    },
    submit(input) {
      ensureIdle()
      const config = saved(input.kind)
      if (!config || input.revision !== config.revision) throw new Error('接口配置已变化，请重新打开并确认。')
      const spec = prepare(config, input)
      const { kind, model, base, protocol, path } = config
      const job = {
        id: randomUUID(), kind, model, base, protocol, path, state: 'sending',
        title: String(input.title || '自由创作').slice(0, 150), at: Date.now(),
        source: String(input.source || '').slice(0, 200),
      }
      db.prepare('INSERT INTO jobs(id,summary,request) VALUES(?,?,?)').run(job.id, JSON.stringify(job), JSON.stringify(spec))
      return start(job, config, spec, { first: input.first, last: input.last })
    },
    stop(id) {
      const controller = active.get(id)
      if (!controller) throw new Error('任务已停止，请查看最新状态。')
      controller.abort()
    },
    resume(id, revision) {
      ensureIdle()
      const { request, text, ...job } = detail(id)
      const config = saved(job.kind)
      if (!job.remote || job.state !== 'paused') throw new Error('当前记录没有可继续查询的任务。')
      if (!config || config.revision !== revision || ['base', 'model', 'protocol', 'path'].some(key => config[key] !== job[key])) {
        throw new Error('请先在接口设置中恢复该任务的地址、协议和模型。')
      }
      update(job, { state: 'running', error: '' })
      return start(job, config, request, null)
    },
    remove(id) {
      if (active.has(id)) throw new Error('请先停止等待。')
      db.prepare('DELETE FROM jobs WHERE id=?').run(id)
      notify(id)
    },
    close() {
      closed = true
      for (const controller of active.values()) controller.abort()
      db.close()
    },
  }
}
