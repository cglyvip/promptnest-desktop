import { isDocument, now, newId } from './domain.mjs'
import { allDocuments, stageDocuments, getDocument } from './replica.mjs'
import { mergeBackup, noteUse, parseBackup } from './workspace.mjs'

export function view(state) {
  return { documents: allDocuments(state.replica), usage: state.usage }
}

export function change(state, command) {
  if (command.action === 'import') return mergeBackup(state, parseBackup(command.text))
  if (command.action === 'use') return { state: noteUse(state, command.id) }
  if (command.action !== 'put' || !isDocument(command.doc)) throw new Error('保存数据格式无效。')
  let doc = command.doc
  const current = getDocument(state.replica, doc.id)
  const stale = JSON.stringify(current ?? null) !== JSON.stringify(command.previous ?? null)
  if (stale) {
    if (!command.allowCopy) throw new Error('记录已经更新，请重新选择后再操作。')
    doc = { ...doc, id: newId(), conflictOf: doc.conflictOf ?? doc.id, updatedAt: now() }
  }
  if (!stale && JSON.stringify(current) === JSON.stringify(doc)) return { state, id: doc.id, updatedAt: doc.updatedAt }
  return { state: { ...state, replica: stageDocuments(state.replica, [doc]) }, id: doc.id, updatedAt: doc.updatedAt, stale }
}

