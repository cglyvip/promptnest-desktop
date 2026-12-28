import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { copyConflict, isDocument, isId, MAX_BATCH, MAX_DOCUMENT_BYTES, newId, PAGE_SIZE } from '../src/domain.mjs'

const MAX_BODY = (MAX_DOCUMENT_BYTES + 1024) * MAX_BATCH
const digest = text => createHash('sha256').update(text).digest()

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function checkBatch(request) {
  const { protocol, serverId, cursor, changes } = request ?? {}
  if (protocol !== 1 || !Number.isSafeInteger(cursor) || cursor < 0 || !(serverId === null || isId(serverId))
    || !Array.isArray(changes) || changes.length > MAX_BATCH || changes.some(change =>
      !change || !isId(change.opId) || change.opId.length > 64 || !Number.isSafeInteger(change.baseRev)
      || change.baseRev < 0 || !isDocument(change.doc))
    || new Set(changes.map(change => change.opId)).size !== changes.length) {
    throw new RequestError(400, '请求格式或记录无效')
  }
}

export function openService(filename) {
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  db.exec('CREATE TABLE IF NOT EXISTS metadata(id INTEGER PRIMARY KEY, server TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS operations(rev INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT UNIQUE, hash TEXT, doc_id TEXT);' +
    'CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY, rev INTEGER UNIQUE, value TEXT);')
  db.prepare('INSERT OR IGNORE INTO metadata VALUES(1, ?)').run(newId())
  const serverId = db.prepare('SELECT server FROM metadata WHERE id=1').get().server
  const lastRev = db.prepare('SELECT IFNULL(MAX(rev),0) AS rev FROM operations')
  const lookup = db.prepare('SELECT rev, doc_id, hash FROM operations WHERE op=?')
  const current = db.prepare('SELECT rev FROM library WHERE id=?')
  const add = db.prepare('INSERT INTO operations(op,hash,doc_id) VALUES(?,?,?)')
  const save = db.prepare('INSERT OR REPLACE INTO library(id,rev,value) VALUES(?,?,?)')
  const page = db.prepare('SELECT rev,value FROM library WHERE rev>? ORDER BY rev LIMIT ?')

  function applyChange({ opId, baseRev, doc }) {
    const hash = digest(JSON.stringify([baseRev, doc])).toString('hex')
    const previous = lookup.get(opId)
    if (previous) {
      if (previous.hash !== hash) throw new RequestError(409, '操作编号重复，记录不一致')
      return { opId, rev: previous.rev, id: previous.doc_id }
    }
    const revision = current.get(doc.id)?.rev ?? 0
    if (revision !== baseRev) {
      const branch = 'conflict-' + opId
      if (current.get(branch)) throw new RequestError(409, '副本编号已存在')
      doc = copyConflict(doc, branch, doc.updatedAt)
      if (!isDocument(doc)) throw new RequestError(413, '冲突副本过大')
    }
    const { lastInsertRowid: rev } = add.run(opId, hash, doc.id)
    save.run(doc.id, rev, JSON.stringify(doc))
    return { opId, rev, id: doc.id }
  }

  function exchange(request) {
    checkBatch(request)
    db.exec('BEGIN IMMEDIATE')
    try {
      if ((request.serverId !== null && request.serverId !== serverId) || request.cursor > lastRev.get().rev) {
        throw new RequestError(409, '同步库与本机记录不匹配')
      }
      const acknowledgements = request.changes.map(applyChange)
      const rows = page.all(request.cursor, PAGE_SIZE + 1)
      const records = rows.slice(0, PAGE_SIZE).map(row => ({ rev: row.rev, doc: JSON.parse(row.value) }))
      const cursor = records.at(-1)?.rev ?? request.cursor
      db.exec('COMMIT')
      return { serverId, cursor, more: rows.length > PAGE_SIZE, records, acknowledgements }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { exchange, close: () => db.close() }
}

export function createSyncServer({ filename, secret }) {
  if (typeof secret !== 'string' || secret.trim().length < 24 || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new Error('请设置至少 24 位、无空格的同步密钥。')
  }
  const service = openService(filename)
  const expected = digest('Bearer ' + secret)
  const server = createServer({ requestTimeout: 20000 }, async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    try {
      if (request.method !== 'POST' || request.url !== '/v1/sync') throw new RequestError(404, '路径无效')
      if (!timingSafeEqual(expected, digest(request.headers.authorization ?? ''))) throw new RequestError(401, '无法验证密钥')
      if (Number(request.headers['content-length']) > MAX_BODY) throw new RequestError(413, '请求过大')
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > MAX_BODY) throw new RequestError(413, '请求过大')
        chunks.push(chunk)
      }
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      catch { throw new RequestError(400, 'JSON 无效') }
      response.end(JSON.stringify(service.exchange(body)))
    } catch (error) {
      response.statusCode = error.status ?? 500
      response.end(JSON.stringify({ error: error.status ? error.message : '同步库处理失败' }))
    }
  })
  server.once('close', service.close)
  return server
}

