import { isShotSnapshot, shotTextFields } from './shot-schema.mjs'
import { definitionsValid, validCombinations } from './variable-rules.mjs'

export const SCHEMA_VERSION = 1
export const MAX_DOCUMENT_BYTES = 256 * 1024
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024
export const MAX_BATCH = 12
export const PAGE_SIZE = 24

const field = (id, label, multiline = false) => ({ id, label, multiline })

export const BUILTIN_TYPES = [
  { id: 'text', name: '文本对话', tone: 'violet', fields: [] },
  { id: 'image', name: '生图提示词', tone: 'pink', fields: [field('negative', '负面提示词', true), field('ratio', '画幅比例'), field('style', '构图与风格'), field('parameters', '模型参数')] },
  { id: 'video', name: '视频生成', tone: 'blue', fields: [field('shots', '分镜与动作', true), field('camera', '镜头与运镜'), field('duration', '时长'), field('ratio', '画幅比例'), field('negative', '负面提示词', true)] },
  { id: 'audio', name: '音频与音乐', tone: 'amber', fields: [field('style', '风格与情绪'), field('duration', '时长'), field('instruments', '乐器与节奏')] },
  { id: 'code', name: '代码开发', tone: 'green', fields: [field('language', '编程语言'), field('constraints', '工程约束', true)] },
  { id: 'marketing', name: '营销内容', tone: 'orange', fields: [field('audience', '目标受众'), field('channel', '发布渠道')] },
  { id: 'custom', name: '通用自定义', tone: 'slate', fields: [] },
]
export const VALID_TONES = ['violet', 'pink', 'blue', 'amber', 'green', 'orange', 'slate']
export const ROLES = { system: 'System', user: 'User', assistant: 'Assistant' }
const ID = /^[a-zA-Z0-9_-]{1,80}$/
const date = value => value === null || typeof value === 'string' && Number.isFinite(Date.parse(value))
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const isId = value => typeof value === 'string' && ID.test(value) && !Object.hasOwn(Object.prototype, value)
export const now = () => new Date().toISOString()
export const newId = () => crypto.randomUUID()
export const byteSize = value => new TextEncoder().encode(JSON.stringify(value)).length
const boundedString = (value, limit) => typeof value === 'string' && value.length <= limit
const nonempty = (value, limit) => boundedString(value, limit) && Boolean(value.trim())
const validStringMap = (value, keyLimit, valueLimit, maxEntries) => record(value) && Object.keys(value).length <= maxEntries && Object.entries(value).every(([key, text]) => nonempty(key, keyLimit) && boundedString(text, valueLimit))

export function isContent(p) {
  return record(p) && nonempty(p.title, 150) && boundedString(p.description, 1000) && isId(p.typeId)
    && boundedString(p.model, 140) && boundedString(p.folder, 100)
    && ['plain', 'chat'].includes(p.format) && boundedString(p.content, 30000)
    && Array.isArray(p.messages) && p.messages.length <= 16 && p.messages.every(m => record(m) && Object.hasOwn(ROLES, m.role) && boundedString(m.content, 30000))
    && (p.format !== 'chat' || (p.messages.length > 0 && p.messages.some(message => message.content.trim())))
    && Array.isArray(p.tags) && p.tags.length <= 32 && p.tags.every(tag => nonempty(tag, 48))
    && validStringMap(p.fields, 80, 30000, 24) && Object.keys(p.fields).every(isId)
    && (p.fieldLabels === undefined || (validStringMap(p.fieldLabels, 80, 48, 24) && Object.keys(p.fieldLabels).every(isId)))
    && (p.studio === undefined || (p.format === 'plain' && isShotSnapshot(p.studio, p.typeId)))
    && validStringMap(p.variables, 64, 8000, 64)
    && (p.variableDefs === undefined || definitionsValid(p.variableDefs))
    && validCombinations(p.variableSets)
}

export function isDocument(doc) {
  if (!record(doc) || !isId(doc.id) || !date(doc.createdAt) || !doc.createdAt || !date(doc.updatedAt) || !doc.updatedAt
    || !date(doc.deletedAt) || (doc.conflictOf !== null && !isId(doc.conflictOf))) return false
  if (doc.kind === 'type') {
    return !BUILTIN_TYPES.some(type => type.id === doc.id) && nonempty(doc.name, 48) && VALID_TONES.includes(doc.tone)
      && Array.isArray(doc.fields) && doc.fields.length <= 12 && new Set(doc.fields.map(entry => entry?.id)).size === doc.fields.length
      && doc.fields.every(entry => record(entry) && isId(entry.id) && nonempty(entry.label, 48) && typeof entry.multiline === 'boolean')
      && byteSize(doc) <= MAX_DOCUMENT_BYTES
  }
  return doc.kind === 'prompt' && isContent(doc) && typeof doc.favorite === 'boolean'
    && (doc.quick === undefined || typeof doc.quick === 'boolean')
    && Array.isArray(doc.history) && doc.history.length <= 30
    && doc.history.every(version => record(version) && isId(version.id) && date(version.at) && version.at && isContent(version.content))
    && byteSize(doc) <= MAX_DOCUMENT_BYTES
}

export function fieldName(prompt, id, types) {
  const current = getType(types, prompt.typeId).fields.find(field => field.id === id)
  const previous = types.flatMap(type => type.fields).find(field => field.id === id)
  return current?.label ?? prompt.fieldLabels?.[id] ?? previous?.label ?? '已移除字段'
}

export function getType(types, id) {
  return types.find(type => type.id === id) ?? { id, name: '已移除的类型', tone: 'slate', fields: [] }
}

export function promptContent(prompt) {
  return {
    title: prompt.title, description: prompt.description, typeId: prompt.typeId, model: prompt.model,
    folder: prompt.folder, format: prompt.format, content: prompt.content, messages: prompt.messages,
    tags: prompt.tags, fields: prompt.fields, variables: prompt.variables,
    ...(prompt.variableDefs ? { variableDefs: prompt.variableDefs } : {}),
    ...(prompt.variableSets?.length ? { variableSets: prompt.variableSets } : {}),
    ...(prompt.quick !== undefined ? { quick: prompt.quick } : {}),
    ...(prompt.fieldLabels ? { fieldLabels: prompt.fieldLabels } : {}),
    ...(prompt.studio ? { studio: prompt.studio } : {}),
  }
}

export function blankContent(typeId = 'text') {
  return {
    title: '', description: '', typeId, model: '', folder: '', format: 'plain', content: '',
    messages: [{ role: 'user', content: '' }], tags: [], fields: {}, variables: {},
  }
}

export function variablesIn(p, includeStudio = true) {
  const parts = p.format === 'chat' ? p.messages.map(message => message.content) : [p.content]
  parts.push(...Object.values(p.fields))
  if (includeStudio && p.studio) {
    for (const key of Object.keys(shotTextFields(p.studio))) parts.push(p.studio[key])
  }
  const names = parts.flatMap(part => [...part.matchAll(/{{\s*([^{}\n]+?)\s*}}/g)].map(match => match[1].trim()))
  return [...new Set(names.filter(name => name.length > 0 && name.length <= 64))]
}

// Filling a variable never interpolates the replacement text again. Number
// and choice variables are validated by the UI before their value is copied.
export function valueFor(prompt, name, values) {
  return Object.hasOwn(values, name) ? values[name] : (prompt.variables?.[name] ?? '')
}

export function interpolate(text, values) {
  return text.replace(/{{\s*([^{}\n]+?)\s*}}/g, (match, key) => {
    const name = key.trim()
    return Object.hasOwn(values, name) ? (values[name] || match) : match
  })
}

export function promptOutput(prompt, type, values = prompt.variables, includeFields = false) {
  const text = prompt.format === 'chat'
    ? prompt.messages.map(message => '[' + ROLES[message.role] + ']\n' + interpolate(message.content, values)).join('\n\n')
    : interpolate(prompt.content, values)
  if (!includeFields) return text
  const fields = Object.entries(prompt.fields).filter(([, value]) => value.trim()).map(([id, value]) => {
    const label = type.fields.find(entry => entry.id === id)?.label ?? prompt.fieldLabels?.[id] ?? id
    return '[' + label + ']\n' + interpolate(value, values)
  })
  return [text, ...fields].filter(Boolean).join('\n\n')
}

// Separate the three things a user decides to paste: the positive prompt,
// the negative prompt and the model parameters. Reviewing them one at a time
// is a read-only view; nothing is sent anywhere.
export function promptSections(prompt, type, values = prompt.variables) {
  const positive = prompt.format === 'chat'
    ? prompt.messages.map(message => '[' + ROLES[message.role] + ']\n' + interpolate(message.content, values)).join('\n\n')
    : interpolate(prompt.content, values)
  const parameters = []
  let negative = ''
  for (const [id, value] of Object.entries(prompt.fields)) {
    if (!value.trim()) continue
    const label = type.fields.find(entry => entry.id === id)?.label ?? prompt.fieldLabels?.[id] ?? id
    const text = interpolate(value, values)
    if (id === 'negative') negative = text
    else parameters.push({ id, label, text })
  }
  return { positive, negative, parameters }
}

function sizedPrompt(doc) {
  // Leave room for a longer id and conflictOf if this edit forks during sync.
  const limit = MAX_DOCUMENT_BYTES - 384
  while (doc.history.length && byteSize(doc) > limit) doc.history.pop()
  if (byteSize(doc) > limit) throw new Error('内容超过单条记录上限，请拆分成多条提示词。')
  if (!isDocument(doc)) throw new Error('提示词字段格式不正确，或者内容超过大小限制。')
  return doc
}

export function savePrompt(previous, input, at = now()) {
  const content = promptContent(input)
  if (!isContent(content)) throw new Error('请填写有效的标题和内容，并检查字段长度。')
  if (previous && JSON.stringify(promptContent(previous)) === JSON.stringify(content)) return previous
  const history = previous ? [
    { id: newId(), at: previous.updatedAt, content: promptContent(previous) },
    ...previous.history,
  ].slice(0, 30) : []
  return sizedPrompt({
    id: previous?.id ?? newId(), kind: 'prompt', createdAt: previous?.createdAt ?? at,
    updatedAt: at, deletedAt: previous?.deletedAt ?? null, conflictOf: previous?.conflictOf ?? null,
    favorite: previous?.favorite ?? false, ...(previous?.quick !== undefined ? { quick: previous.quick } : {}), ...content, history,
  })
}

export function saveType(previous, input, at = now()) {
  const result = {
    id: previous?.id ?? newId(), kind: 'type', createdAt: previous?.createdAt ?? at, updatedAt: at,
    deletedAt: previous?.deletedAt ?? null, conflictOf: previous?.conflictOf ?? null,
    name: input.name.trim(), tone: input.tone, fields: input.fields.map(entry => ({ ...entry, label: entry.label.trim() })),
  }
  if (!isDocument(result) || new Set(result.fields.map(entry => entry.label.toLowerCase())).size !== result.fields.length) {
    throw new Error('请输入类型名称，且字段名称应各不相同。')
  }
  return result
}

export function copyConflict(doc, id, at = now()) {
  return { ...doc, id, conflictOf: doc.conflictOf ?? doc.id, updatedAt: at }
}

export function syncUrl(input) {
  let url
  try { url = new URL(input.trim()) } catch { throw new Error('请输入有效的同步服务地址。') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('同步地址需使用 HTTPS。本机调试可使用 http://127.0.0.1 地址。')
  }
  return url.href.replace(/\/+$/, '')
}

export function appendRoute(url) { return syncUrl(url) + '/v1/sync' }
