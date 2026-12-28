import { blankContent, isDocument, isId, newId, now, savePrompt, SCHEMA_VERSION } from './domain.mjs'
import { EXAMPLES } from './examples.mjs'
import { allDocuments, createReplica, getDocument, stageDocuments } from './replica.mjs'

const BACKUP_FORMAT = 'promptnest-backup'

export function createWorkspace({ examples = true } = {}) {
  return { version: SCHEMA_VERSION, replica: createReplica(examples ? EXAMPLES : []), usage: {} }
}

export function noteUse(state, id, at = now()) {
  if (!getDocument(state.replica, id)) return state
  const previous = state.usage[id]?.count ?? 0
  return { ...state, usage: { ...state.usage, [id]: { count: previous + 1, at } } }
}

export function makeBackup(state) {
  return { format: BACKUP_FORMAT, version: SCHEMA_VERSION, exportedAt: now(), documents: allDocuments(state.replica), usage: state.usage }
}

function parseLegacy(items) {
  return items.map(item => {
    if (!item || typeof item.title !== 'string' || typeof item.content !== 'string' || typeof item.type !== 'string') {
      throw new Error('旧版备份中存在无效的提示词。')
    }
    const convertNewlines = value => value.replaceAll('\\n', '\n')
    const content = {
      ...blankContent(item.type), title: item.title, content: convertNewlines(item.content),
      description: item.description ?? '', tags: item.tags ?? [], variables: item.variables ?? {},
    }
    const previous = (item.versions ?? []).filter(value => typeof value === 'string' && value !== item.content).slice(-30).reverse()
    return {
      ...savePrompt(null, content), id: isId(item.id) ? item.id : newId(), favorite: Boolean(item.favorite),
      history: previous.map(value => ({ id: newId(), at: now(), content: { ...content, content: convertNewlines(value) } })),
    }
  })
}

export function parseBackup(text) {
  let backup
  try { backup = JSON.parse(text) } catch { throw new Error('备份文件不是有效的 JSON。') }
  if (Array.isArray(backup)) {
    const documents = parseLegacy(backup)
    const usage = {}
    for (const [index, item] of backup.entries()) {
      if (Number.isSafeInteger(item.uses) && item.uses > 0) usage[documents[index].id] = { count: item.uses, at: documents[index].updatedAt }
    }
    backup = { format: BACKUP_FORMAT, version: SCHEMA_VERSION, documents, usage }
  }
  if (backup?.format !== BACKUP_FORMAT || backup.version !== SCHEMA_VERSION || !Array.isArray(backup.documents)
    || !backup.documents.every(isDocument) || new Set(backup.documents.map(doc => doc.id)).size !== backup.documents.length) {
    throw new Error('备份格式无效，或者包含无法识别的记录。')
  }
  const usage = Object.fromEntries(Object.entries(backup.usage ?? {}).filter(([id, entry]) => isId(id) && Number.isSafeInteger(entry?.count) && entry.count > 0 && Number.isFinite(Date.parse(entry.at))))
  return { documents: backup.documents, usage }
}

export function mergeBackup(state, backup) {
  const { documents, usage } = backup
  const mapIds = new Map()
  const existingCopies = new Map()
  const additions = new Map()
  let conflicts = 0
  for (const doc of allDocuments(state.replica)) {
    if (!doc.conflictOf) continue
    const key = JSON.stringify({ ...doc, id: '' })
    existingCopies.set(key, doc.id)
  }
  function add(doc) {
    const previous = getDocument(state.replica, doc.id)
    if (!previous) {
      additions.set(doc.id, doc)
      return
    }
    if (JSON.stringify(previous) === JSON.stringify(doc)) return
    const copy = { ...doc, id: '', conflictOf: doc.conflictOf ?? doc.id }
    const key = JSON.stringify(copy)
    const matchingId = existingCopies.get(key)
    const id = matchingId ?? newId()
    mapIds.set(doc.id, id)
    if (matchingId) return
    additions.set(doc.id, { ...copy, id })
    conflicts++
  }
  // Resolve type collisions first, including types referenced by older versions.
  for (const doc of documents) if (doc.kind === 'type') add(doc)
  const typeIds = new Map(mapIds)
  for (const doc of documents) {
    if (doc.kind !== 'prompt') continue
    const next = { ...doc, typeId: typeIds.get(doc.typeId) ?? doc.typeId }
    next.history = doc.history.map(version => {
      const typeId = typeIds.get(version.content.typeId)
      return typeId ? { ...version, content: { ...version.content, typeId } } : version
    })
    add(next)
  }
  const newDocuments = documents.flatMap(doc => additions.has(doc.id) ? [additions.get(doc.id)] : [])
  const joinedUsage = { ...state.usage }
  for (const doc of documents.filter(item => item.kind === 'prompt')) {
    const entry = Object.hasOwn(usage, doc.id) ? usage[doc.id] : undefined
    const id = mapIds.get(doc.id) ?? doc.id
    if (entry && (!joinedUsage[id] || entry.at > joinedUsage[id].at)) joinedUsage[id] = entry
  }
  return {
    state: { ...state, replica: stageDocuments(state.replica, newDocuments), usage: joinedUsage },
    imported: newDocuments.length, conflicts,
  }
}
