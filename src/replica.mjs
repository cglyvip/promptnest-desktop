import { copyConflict, isDocument, isId, MAX_BATCH, newId, now } from './domain.mjs'

export function createReplica(samples = []) {
  return {
    serverId: null, cursor: 0,
    known: Object.fromEntries(samples.map(doc => [doc.id, { rev: 0, doc }])),
    pending: {}, flight: null, lastSyncAt: null,
  }
}

export function allDocuments(replica) {
  const visible = new Map(Object.values(replica.known).map(({ doc }) => [doc.id, doc]))
  for (const { doc } of Object.values(replica.pending)) visible.set(doc.id, doc)
  return [...visible.values()]
}

export function getDocument(replica, id) {
  if (!isId(id)) return undefined
  return replica.pending[id]?.doc ?? replica.known[id]?.doc
}

export function stageDocuments(replica, documents) {
  if (documents.length === 0) return replica
  const pending = { ...replica.pending }
  for (const doc of documents) {
    if (!isDocument(doc)) throw new Error('无法保存这条记录，请检查内容长度和字段。')
    if (getDocument(replica, doc.id) === doc) continue
    const baseRev = pending[doc.id]?.baseRev ?? replica.known[doc.id]?.rev ?? 0
    const baseTip = pending[doc.id] ? pending[doc.id].baseTip : replica.known[doc.id]?.tip
    pending[doc.id] = { opId: newId(), baseRev, baseTip: baseTip ?? null, doc }
  }
  return { ...replica, pending }
}

export function startExchange(replica) {
  return replica.flight ? replica : { ...replica, flight: Object.values(replica.pending).slice(0, MAX_BATCH) }
}

export function exchangeRequest(replica) {
  return { protocol: 1, serverId: replica.serverId, cursor: replica.cursor, changes: replica.flight }
}

function validRevision(value) { return Number.isSafeInteger(value) && value > 0 }

export function finishExchange(replica, response, at = now()) {
  const { serverId, cursor, more, records, acknowledgements } = response ?? {}
  const flight = replica.flight
  if (!flight || !isId(serverId) || (replica.serverId && replica.serverId !== serverId) || !Number.isSafeInteger(cursor)
    || cursor < replica.cursor || typeof more !== 'boolean' || (more && cursor <= replica.cursor)
    || !Array.isArray(records) || !Array.isArray(acknowledgements) || acknowledgements.length !== flight.length
    || records.some(entry => !entry || !validRevision(entry.rev) || entry.rev <= replica.cursor || entry.rev > cursor || !isDocument(entry.doc))) {
    throw new Error('同步服务返回了无效的记录，已保留本地修改。')
  }

  const pending = { ...replica.pending }
  const known = { ...replica.known }
  const ackById = new Map(acknowledgements.map(entry => [entry?.opId, entry]))
  const setKnown = (doc, rev) => {
    if (rev > (known[doc.id]?.rev ?? 0)) known[doc.id] = { doc, rev }
  }
  for (const sent of flight) {
    const entry = ackById.get(sent.opId)
    if (!entry || !validRevision(entry.rev) || (entry.id !== sent.doc.id && entry.id !== 'conflict-' + sent.opId)) {
      throw new Error('同步服务返回了无效的确认，已保留本地修改。')
    }
    const conflict = entry.id !== sent.doc.id
    const accepted = conflict ? copyConflict(sent.doc, entry.id, sent.doc.updatedAt) : sent.doc
    setKnown(accepted, entry.rev)
    const latest = pending[sent.doc.id]
    if (!latest) continue
    delete pending[sent.doc.id]
    if (latest.opId !== sent.opId) {
      const doc = conflict ? copyConflict(latest.doc, entry.id, latest.doc.updatedAt) : latest.doc
      pending[entry.id] = { ...latest, baseRev: entry.rev, doc }
    }
  }
  for (const { doc, rev } of records) setKnown(doc, rev)
  return { ...replica, serverId, cursor, pending, known, flight: null, lastSyncAt: at }
}

export function detachReplica(replica) {
  const samples = []
  const modified = []
  for (const doc of allDocuments(replica)) {
    const row = replica.known[doc.id]
    if (!replica.pending[doc.id] && row?.rev === 0 && !row.tip) samples.push(doc)
    else modified.push(doc)
  }
  return stageDocuments(createReplica(samples), modified)
}
