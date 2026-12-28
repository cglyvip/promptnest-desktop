import { mkdir, readdir, readFile, writeFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDocument, isId, newId, now, MAX_DOCUMENT_BYTES } from '../src/domain.mjs'

export const filePattern = /^([a-f0-9-]{36})\.json$/
export const directoryName = 'PromptNest.library'

export async function prepareFolder(folder) {
  if (!(await stat(folder)).isDirectory()) throw new Error('请选择可写的文件夹。')
  const path = join(folder, directoryName)
  await mkdir(path, { recursive: true })
  return path
}

async function readCommit(path, opId) {
  const filename = join(path, opId + '.json')
  const info = await stat(filename)
  if (!info.isFile() || info.size > MAX_DOCUMENT_BYTES + 1024) throw new Error('同步目录中存在无效的文件。')
  return parseCommit(await readFile(filename, 'utf8'), opId)
}

export function parseCommit(text, opId) {
  const commit = JSON.parse(text)
  if (commit.version !== 1 || commit.opId !== opId || !isDocument(commit.doc)
    || !(commit.parent === null || isId(commit.parent))) throw new Error('同步文件校验失败，请检查网盘同步状态。')
  return commit
}

export function createCommit(change) {
  const { opId, doc, baseTip } = change
  if (!filePattern.test(opId + '.json')) throw new Error('同步操作编号无效。')
  return { version: 1, opId, parent: baseTip ?? null, doc }
}

async function publish(path, change) {
  const commit = createCommit(change)
  const { opId } = commit
  const temporary = join(path, '.' + newId() + '.part')
  const final = join(path, opId + '.json')
  let existing
  try { existing = await readCommit(path, opId) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(commit)) throw new Error('已存在内容不同的同步操作。')
    return existing
  }
  await writeFile(temporary, JSON.stringify(commit), { flag: 'wx', flush: true })
  try { await rename(temporary, final) }
  catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
  return commit
}

// Each file names its parent. A fork keeps both leaves even if cloud drives
// deliver files in different orders or the devices have different clocks.
function branches(entries) {
  const roots = new Map()
  const children = new Map()
  for (const [opId, entry] of entries) {
    const target = entry.parent ? children : roots
    const key = entry.parent ?? entry.id
    if (!target.has(key)) target.set(key, [])
    target.get(key).push(opId)
  }
  const stack = [...roots].map(([id, siblings]) => ({ id, root: id, siblings }))
  const assigned = new Map()
  const tips = new Map()
  while (stack.length) {
    const { id, root, siblings } = stack.pop()
    siblings.sort().forEach((opId, index) => {
      const slot = index === 0 ? id : 'conflict-' + opId
      assigned.set(opId, slot)
      if (children.has(opId)) stack.push({ id: slot, root, siblings: children.get(opId) })
      else {
        if (tips.has(slot)) throw new Error('同步文件中存在重复的记录编号。')
        tips.set(slot, { opId, root })
      }
    })
  }
  if (assigned.size !== entries.size) throw new Error('同步目录缺少关联文件，等待网盘完成下载后重试。')
  return { assigned, tips }
}

export function folderTransport() {
  const exchange = collectionTransport()
  return async (folder, replica) => {
    const path = join(folder, directoryName)
    const listing = await readdir(path, { withFileTypes: true })
    const ids = listing.filter(file => file.isFile()).map(file => filePattern.exec(file.name)?.[1]).filter(Boolean)
    return exchange({ path, ids, read: id => readCommit(path, id), write: change => publish(path, change) }, replica)
  }
}

// Both the shared directory and WebDAV store immutable changes. Resolve the
// same parent graph on either transport, including retries after a lost reply.
export function collectionTransport() {
  let previousPath
  const cache = new Map()
  return async function exchange({ path, ids, read, write }, replica) {
    if (previousPath !== path) {
      previousPath = path
      cache.clear()
    }
    const entries = new Map()
    const loaded = new Map()
    const include = commit => {
      loaded.set(commit.opId, commit.doc)
      entries.set(commit.opId, { parent: commit.parent, id: commit.doc.id })
    }
    for (const opId of ids) {
      if (cache.has(opId)) entries.set(opId, cache.get(opId))
      else include(await read(opId))
    }
    for (const { tip } of Object.values(replica.known)) {
      if (tip && !entries.has(tip)) throw new Error('同步目录尚未下载完整，已保留本机内容。')
    }
    // Check the remote history before publishing local edits into a partial
    // collection. A failed exchange must leave the local outbox intact.
    if (replica.flight.length && entries.size) branches(entries)
    for (const change of replica.flight) include(await write(change))
    const { assigned, tips } = branches(entries)
    const known = Object.fromEntries(Object.entries(replica.known).filter(([, row]) => !row.tip))
    for (const [id, { opId, root }] of tips) {
      if (replica.known[id]?.tip === opId) {
        known[id] = replica.known[id]
        continue
      }
      const doc = loaded.get(opId) ?? (await read(opId)).doc
      const resolved = id === doc.id ? doc : { ...doc, id, conflictOf: root }
      if (!isDocument(resolved)) throw new Error('同步副本过大，请缩减提示词长度。')
      known[id] = { doc: resolved, rev: 0, tip: opId }
    }
    cache.clear()
    for (const [id, value] of entries) cache.set(id, value)
    return { known, assigned }
  }
}

export function finishFolder(replica, { known, assigned }) {
  const pending = { ...replica.pending }
  for (const sent of replica.flight) {
    const latest = pending[sent.doc.id]
    if (!latest) continue
    delete pending[sent.doc.id]
    if (latest.opId === sent.opId) continue
    const id = assigned.get(sent.opId)
    const doc = id === latest.doc.id ? latest.doc : { ...latest.doc, id, conflictOf: sent.doc.id }
    pending[id] = { ...latest, baseTip: sent.opId, doc }
  }
  return { ...replica, known, pending, flight: null, lastSyncAt: now() }
}

