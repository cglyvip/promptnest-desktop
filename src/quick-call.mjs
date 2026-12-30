import { BUILTIN_TYPES, getType, promptOutput } from './domain.mjs'
import { allDocuments } from './replica.mjs'

// A quick-call entry is always produced from the stored template and its
// saved default values. It never performs a model request.
export function quickCallText(doc, types = BUILTIN_TYPES) {
  return promptOutput(doc, getType(types, doc.typeId), doc.variables ?? {}, true)
}

export function quickCallEntries(state, limit = 24) {
  const documents = allDocuments(state.replica)
  const types = [...BUILTIN_TYPES, ...documents.filter(doc => doc.kind === 'type' && !doc.deletedAt)]
  return documents
    .filter(doc => doc.kind === 'prompt' && !doc.deletedAt && doc.quick === true)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit)
    .map(doc => ({
      id: doc.id,
      title: doc.title,
      type: getType(types, doc.typeId).name,
      text: quickCallText(doc, types),
    }))
}
