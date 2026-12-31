import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { kinds, providers, defaults } from '../src/providers.mjs'
import { editAssetTags, newAssetTagName, normalizeAssetTags } from '../src/asset-tags.mjs'
import { publicConnection } from './inference.mjs'

export const ASSET_PACK_FORMAT = 'promptnest-assets'
export const ASSET_PACK_VERSION = 1
export const MAX_ASSET_BYTES = 200 * 1024 * 1024
export const MAX_ASSET_PACK_BYTES = 512 * 1024 * 1024
const MAX_ASSET_PACK_JSON = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024
const MEDIA = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' }
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' }
const ID = /^[a-f0-9]{64}$/
const SHA = /^[a-f0-9]{64}$/
const DATE = /^\d{4}-\d{2}-\d{2}T/
const control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function text(value, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || control.test(value)) return false
  return !required || Boolean(value.trim())
}
function iso(value) {
  return typeof value === 'string' && DATE.test(value) && Number.isFinite(Date.parse(value))
}
function safeName(value) {
  return typeof value === 'string' && value.trim() && value.length <= 160 && !control.test(value)
}
function cleanName(value, fallback = '未命名素材') {
  if (typeof value !== 'string') return fallback
  const name = value.split(/[\\/]/).at(-1).replace(control, '').trim()
  return name.slice(0, 150) || fallback
}
function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 100000000
}
function media(value, mime) {
  if (typeof value !== 'string' || !/^[a-z0-9]+$/i.test(value)) return false
  return mime ? MEDIA[value.toLowerCase()] === mime : Object.hasOwn(MEDIA, value.toLowerCase())
}
function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// Small, deterministic visual signatures stay in the local asset database.
// The renderer generates them from decoded thumbnails; the main process only
// verifies their shape and computes offline similarity.
export function validSignature(value) {
  return Array.isArray(value) && value.length === 128 && value.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
}
export function signatureDistance(left, right) {
  if (!validSignature(left) || !validSignature(right) || left.length !== right.length) return null
  let sum = 0
  for (let i = 0; i < left.length; i++) {
    const delta = left[i] - right[i]
    sum += delta * delta
  }
  return Math.sqrt(sum / left.length)
}
export function similarAssets(rows, signature, limit = 8, options = {}) {
  if (!validSignature(signature)) return []
  return rows.map(row => {
    if (options.exclude && row.id === options.exclude) return null
    const distance = signatureDistance(signature, row.signature)
    return distance == null ? null : { id: row.id, distance, similarity: Math.round((1 - Math.min(1, distance * 2.4)) * 100) }
  }).filter(item => item && item.similarity >= (options.minSimilarity ?? 0))
    .sort((a, b) => a.distance - b.distance).slice(0, Math.max(0, Math.min(2000, limit)))
}

export const ASSET_ORIENTATIONS = ['landscape', 'portrait', 'square']
export const ASSET_SORTS = ['newest', 'oldest', 'updated', 'name', 'largest', 'smallest']

// Deterministic local ordering for the ordinary (non-similarity) list view.
// Missing/unknown sorts fall back to newest so older callers stay unchanged.
export function sortAssets(sort = 'newest') {
  const byNewest = (left, right) => right.created_at.localeCompare(left.created_at)
  const tie = (left, right) => left.id.localeCompare(right.id)
  const compare = {
    newest: (left, right) => byNewest(left, right) || tie(left, right),
    oldest: (left, right) => left.created_at.localeCompare(right.created_at) || tie(left, right),
    updated: (left, right) => right.updated_at.localeCompare(left.updated_at) || byNewest(left, right) || tie(left, right),
    name: (left, right) => left.name.localeCompare(right.name, 'zh-CN') || tie(left, right),
    largest: (left, right) => right.size - left.size || byNewest(left, right) || tie(left, right),
    smallest: (left, right) => left.size - right.size || byNewest(left, right) || tie(left, right),
  }[sort] ?? ((left, right) => byNewest(left, right) || tie(left, right))
  return compare
}

function publicPrompt(doc, versionId) {
  if (!record(doc)) return null
  const history = versionId && versionId !== 'current'
    ? Array.isArray(doc.history) ? doc.history.find(item => item.id === versionId)?.content : null
    : doc
  const content = history ?? doc
  if (!text(content.title, 150, true)) return null
  const body = typeof content.content === 'string' ? content.content
    : Array.isArray(content.messages) ? content.messages.map(m => m?.content).filter(v => typeof v === 'string').join('\n\n') : ''
  return { promptId: doc.id, versionId: versionId || 'current', title: content.title, body: body.slice(0, 30000), model: typeof content.model === 'string' ? content.model.slice(0, 140) : '' }
}

function cleanSource(value) {
  if (!record(value)) return null
  if (value.type === 'prompt' && text(value.id, 80, true) && text(value.versionId || 'current', 80, true)) {
    return { type: 'prompt', id: value.id, versionId: value.versionId || 'current' }
  }
  if (value.type === 'generation' && text(value.id, 80, true)) return { type: 'generation', id: value.id }
  return null
}
function cleanPrompt(value) {
  if (!record(value) || !text(value.promptId, 80, true) || !text(value.versionId || 'current', 80, true)
    || !text(value.title, 150, true) || typeof value.body !== 'string' || value.body.length > 30000
    || !text(value.model || '', 140)) return null
  return { promptId: value.promptId, versionId: value.versionId || 'current', title: value.title, body: value.body, model: value.model || '' }
}
function cleanPreset(value) {
  if (!record(value) || !Object.hasOwn(kinds, value.kind) || !text(value.name, 48, true)
    || !Object.hasOwn(providers, value.protocol) || providers[value.protocol].kind !== value.kind
    || !text(value.base, 512, true) || !text(value.model, 160, true)
    || value.path !== undefined && !text(value.path, 160) || value.site !== undefined && !text(value.site, 32)) return null
  try { return { kind: value.kind, name: value.name.trim(), ...publicConnection(value) } } catch { return null }
}
function publicMeta(row) {
  return { id: row.id, sha256: row.sha256, name: row.name, kind: row.kind, mime: row.mime, ext: row.ext,
    size: row.size, width: row.width, height: row.height, createdAt: row.created_at, updatedAt: row.updated_at,
    origin: row.origin, source: row.source ? JSON.parse(row.source) : null,
    prompt: row.prompt ? JSON.parse(row.prompt) : null, tags: row.tags ? JSON.parse(row.tags) : [],
    hasOriginal: Boolean(row.hasOriginal), hasThumb: Boolean(row.hasThumb),
    hasSignature: Boolean(row.signature), similarity: row.similarity }
}

export function assetPackJson(payload) {
  if (!record(payload) || payload.format !== undefined && payload.format !== ASSET_PACK_FORMAT
    || payload.version !== undefined && payload.version !== ASSET_PACK_VERSION
    || !Array.isArray(payload.assets) || payload.assets.length > 2000 || !Array.isArray(payload.presets) || payload.presets.length > 150) {
    throw new Error('素材迁移包格式无效，或包含过多记录。')
  }
  const assets = payload.assets.map(item => {
    if (!record(item) || !ID.test(item.id) || !SHA.test(item.sha256) || item.id !== item.sha256
      || !safeName(item.name) || !['image', 'video'].includes(item.kind) || !media(item.ext, item.mime)
      || !positiveInt(item.size) || item.size > MAX_ASSET_BYTES || !positiveInt(item.width) || !positiveInt(item.height)
      || !iso(item.createdAt) || !iso(item.updatedAt) || !text(item.origin || '', 160)
      || item.tags !== undefined && (!Array.isArray(item.tags) || item.tags.length > 24 || !item.tags.every(tag => text(tag, 48, true)))
      || item.source !== null && item.source !== undefined && !cleanSource(item.source)
      || item.prompt !== null && item.prompt !== undefined && !cleanPrompt(item.prompt)
      || item.signature !== undefined && item.signature !== null && !validSignature(item.signature)
      || typeof item.hasOriginal !== 'boolean' || typeof item.hasThumb !== 'boolean'
      || (!item.hasOriginal && !item.hasThumb)) return null
    // Binary payloads are transport fields, never manifest fields.
    const { originalBytes, thumbBytes, ...meta } = item
    return { ...meta, origin: item.origin || '', tags: item.tags || [], source: item.source ? cleanSource(item.source) : null,
      prompt: item.prompt ? cleanPrompt(item.prompt) : null, signature: item.signature || null }
  })
  if (assets.some(item => !item) || new Set(assets.map(item => item.id)).size !== assets.length) throw new Error('素材迁移包含有无效或重复的素材记录。')
  const presets = payload.presets.map(cleanPreset)
  if (presets.some(item => !item) || new Set(presets.map(item => item.kind + ':' + item.name)).size !== presets.length) throw new Error('素材迁移包含有无效的模型预设。')
  const bytes = assets.reduce((sum, item) => sum + item.size * 2, 0)
  if (bytes > MAX_ASSET_PACK_BYTES) throw new Error('素材迁移包超过 512 MB。')
  return { format: ASSET_PACK_FORMAT, version: ASSET_PACK_VERSION, assets, presets }
}

export function encodeAssetPack(payload) {
  const manifest = assetPackJson({ format: ASSET_PACK_FORMAT, version: ASSET_PACK_VERSION, ...payload })
  // The JSON manifest carries metadata only. Original files and thumbnails
  // follow it as raw bytes in the exact order recorded by hasOriginal/hasThumb.
  const body = []
  for (const item of manifest.assets) {
    if (item.hasOriginal) {
      const original = payload.assets.find(source => source?.id === item.id)?.originalBytes
      if (!(original instanceof Uint8Array) || original.byteLength !== item.size) throw new Error('素材迁移包缺少原文件字节。')
      body.push(Buffer.from(original))
    }
    if (item.hasThumb) {
      const thumb = payload.assets.find(source => source?.id === item.id)?.thumbBytes
      if (!(thumb instanceof Uint8Array)) throw new Error('素材迁移包缺少缩略图字节。')
      body.push(Buffer.from(thumb))
    }
  }
  const head = Buffer.from(JSON.stringify(manifest))
  if (head.length > MAX_ASSET_PACK_JSON) throw new Error('素材迁移包元数据超过 2 MB。')
  const prefix = Buffer.alloc(12)
  prefix.write('PNAS', 0, 'ascii')
  prefix.writeUInt32LE(ASSET_PACK_VERSION, 4)
  prefix.writeUInt32LE(head.length, 8)
  return Buffer.concat([prefix, head, ...body], 12 + head.length + body.reduce((sum, bytes) => sum + bytes.length, 0))
}

export function decodeAssetPack(input) {
  const bytes = Buffer.from(input)
  if (bytes.length < 12 || bytes.subarray(0, 4).toString('ascii') !== 'PNAS') throw new Error('素材迁移包不是有效的 PromptNest 文件。')
  if (bytes.readUInt32LE(4) !== ASSET_PACK_VERSION) throw new Error('素材迁移包版本不兼容。')
  if (bytes.length > MAX_ASSET_PACK_BYTES + MAX_ASSET_PACK_JSON + 12) throw new Error('素材迁移包超过 512 MB。')
  const headLength = bytes.readUInt32LE(8)
  if (headLength < 2 || headLength > MAX_ASSET_PACK_JSON || 12 + headLength > bytes.length) throw new Error('素材迁移包头损坏。')
  let raw
  try { raw = JSON.parse(bytes.subarray(12, 12 + headLength).toString('utf8')) }
  catch { throw new Error('素材迁移包头不是有效的 JSON。') }
  const manifest = assetPackJson(raw)
  let offset = 12 + headLength
  const assets = manifest.assets.map(item => {
    const result = { ...item }
    if (item.hasOriginal) {
      if (offset + item.size > bytes.length) throw new Error('素材迁移包缺少原文件字节。')
      result.originalBytes = bytes.subarray(offset, offset + item.size)
      if (sha256(result.originalBytes) !== item.sha256) throw new Error('素材原文件校验失败。')
      offset += item.size
    }
    if (item.hasThumb) {
      const thumb = bytes.subarray(offset)
      const length = thumb.length >= 8 && thumb.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? pngLength(thumb) : -1
      if (length < 0 || length > 2 * 1024 * 1024 || offset + length > bytes.length) throw new Error('素材缩略图数据损坏。')
      result.thumbBytes = bytes.subarray(offset, offset + length)
      offset += length
    }
    return result
  })
  if (offset !== bytes.length) throw new Error('素材迁移包含有未识别的尾部数据。')
  return { ...manifest, assets }
}
function pngLength(bytes) {
  if (bytes.length < 33) return -1
  let offset = 8
  let chunks = 0
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const typeBytes = bytes.subarray(offset + 4, offset + 8)
    const type = typeBytes.toString('ascii')
    if (!/^[A-Za-z]{4}$/.test(type) || length > bytes.length - offset - 12) return -1
    const end = offset + 12 + length
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return -1
    chunks++
    offset += 12 + length
    if (type === 'IEND') return length === 0 && chunks > 1 ? offset : -1
  }
  return -1
}

function detect(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('素材文件格式无效。')
  const header = Buffer.from(bytes.subarray(0, 16))
  if (header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { kind: 'image', mime: 'image/png', ext: 'png' }
  if (header.subarray(0, 3).toString('hex') === 'ffd8ff') return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' }
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: 'webp' }
  if (header.toString('ascii', 4, 8) === 'ftyp') return { kind: 'video', mime: 'video/mp4', ext: 'mp4' }
  if (header.subarray(0, 4).toString('hex') === '1a45dfa3') return { kind: 'video', mime: 'video/webm', ext: 'webm' }
  throw new Error('仅支持 PNG、JPG、WebP 图片和 MP4、WebM 视频。')
}

export function assets(filename, options = {}) {
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=4000;' +
    'CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,' +
    ' mime TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,' +
    ' created_at TEXT NOT NULL, updated_at TEXT NOT NULL, origin TEXT NOT NULL DEFAULT "", source TEXT, prompt TEXT, tags TEXT,' +
    ' signature TEXT, original BLOB, thumb BLOB);' +
    'CREATE TABLE IF NOT EXISTS presets(id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,' +
    ' UNIQUE(kind,name));')
  const insert = db.prepare('INSERT INTO assets(id,sha256,name,kind,mime,ext,size,width,height,created_at,updated_at,origin,source,prompt,tags,signature,original,thumb)' +
    ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  const update = db.prepare('UPDATE assets SET updated_at=?, source=?, prompt=?, tags=? WHERE id=?')
  function list(query = {}) {
    const rows = db.prepare('SELECT id,sha256,name,kind,mime,ext,size,width,height,created_at,updated_at,origin,source,prompt,tags,signature,' +
      ' length(original) AS originalLength, length(thumb) AS thumbLength FROM assets ORDER BY created_at DESC,id').all()
    const needle = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 160) : ''
    const kind = ['image', 'video'].includes(query.kind) ? query.kind : ''
    const orientation = ASSET_ORIENTATIONS.includes(query.orientation) ? query.orientation : ''
    const sort = ASSET_SORTS.includes(query.sort) ? query.sort : 'newest'
    const tag = typeof query.tag === 'string' ? query.tag.trim() : ''
    const tags = Array.isArray(query.tags)
      ? [...new Set(query.tags.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean))].slice(0, 24)
      : []
    const requiredTags = [...new Set([...(tag ? [tag] : []), ...tags])]
    let visible = rows.filter(row => {
      if (kind && row.kind !== kind) return false
      if (orientation === 'landscape' && !(row.width > row.height)) return false
      if (orientation === 'portrait' && !(row.width < row.height)) return false
      if (orientation === 'square' && row.width !== row.height) return false
      if (requiredTags.length && !requiredTags.every(name => (row.tags ? JSON.parse(row.tags) : []).includes(name))) return false
      if (!needle) return true
      const prompt = row.prompt ? JSON.parse(row.prompt) : null
      return [row.name, row.origin, row.kind === 'image' ? '图片' : '视频', ...(row.tags ? JSON.parse(row.tags) : []),
        prompt?.title, prompt?.body, prompt?.model, row.source].filter(Boolean).join('\n').toLowerCase().includes(needle)
    })
    if (query.source && ['prompt', 'generation'].includes(query.source.type)) {
      visible = visible.filter(row => {
        const source = row.source ? JSON.parse(row.source) : null
        return source?.type === query.source.type && (!query.source.id || source.id === query.source.id) &&
          (!query.source.versionId || source.versionId === query.source.versionId)
      })
    }
    let similarity = query.signature
    let exclude = typeof query.exclude === 'string' && ID.test(query.exclude) ? query.exclude : ''
    if (query.similarTo !== undefined) {
      checkId(query.similarTo)
      const source = rows.find(row => row.id === query.similarTo)
      if (!source) throw new Error('本机找不到该素材。')
      if (!source.signature) throw new Error('该素材没有可用的视觉签名。')
      similarity = JSON.parse(source.signature)
      exclude = query.similarTo
    }
    const scores = new Map()
    if (similarity) {
      const limit = Number.isInteger(query.limit) ? Math.max(1, Math.min(50, query.limit)) : 8
      const minSimilarity = Number.isFinite(query.minSimilarity) ? Math.max(0, Math.min(100, query.minSimilarity)) : 0
      const matches = similarAssets(rows.map(row => ({ id: row.id, signature: row.signature ? JSON.parse(row.signature) : null })),
        similarity, rows.length || 1, { exclude, minSimilarity })
      for (const item of matches) scores.set(item.id, item.similarity)
      visible = visible.filter(row => scores.has(row.id)).sort((a, b) => scores.get(b.id) - scores.get(a.id)).slice(0, limit)
    } else {
      visible = [...visible].sort(sortAssets(sort))
    }
    return visible.map(row => publicMeta({ ...row, hasOriginal: row.originalLength > 0, hasThumb: row.thumbLength > 0,
      similarity: scores.get(row.id) }))
  }
  function checkId(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('素材编号无效。')
  }
  function detail(id) {
    checkId(id)
    const row = db.prepare('SELECT id,sha256,name,kind,mime,ext,size,width,height,created_at,updated_at,origin,source,prompt,tags,signature,' +
      ' length(original) AS originalLength, length(thumb) AS thumbLength FROM assets WHERE id=?').get(id)
    if (!row) throw new Error('本机找不到该素材。')
    return publicMeta({ ...row, hasOriginal: row.originalLength > 0, hasThumb: row.thumbLength > 0 })
  }
  function add(input) {
    if (!record(input)) throw new Error('素材数据格式无效。')
    const original = input.original
    const thumb = input.thumb
    if (!(original instanceof Uint8Array) || original.byteLength < 24 || original.byteLength > MAX_ASSET_BYTES) throw new Error('原文件须为 200 MB 以内的有效图片或视频。')
    if (!(thumb instanceof Uint8Array) || thumb.byteLength < 33 || thumb.byteLength > 2 * 1024 * 1024
      || Buffer.from(thumb.subarray(0, 8)).toString('hex') !== '89504e470d0a1a0a') throw new Error('缩略图须为有效的 PNG。')
    const type = detect(original)
    const digest = sha256(original)
    const existing = db.prepare('SELECT id FROM assets WHERE id=?').get(digest)
    if (existing) return { asset: detail(digest), duplicate: true }
    let tags
    try { tags = normalizeAssetTags(input.tags ?? []) } catch { throw new Error('素材元数据无效。') }
    if (!safeName(input.name) || !positiveInt(input.width) || !positiveInt(input.height)
      || input.width * input.height > 100000000 || input.width > 20000 || input.height > 20000
      || !text(input.origin || '', 160) || input.signature != null && !validSignature(input.signature)
      || input.source != null && !cleanSource(input.source) || input.prompt != null && !cleanPrompt(input.prompt)) {
      throw new Error('素材元数据无效。')
    }
    if (db.prepare('SELECT 1 FROM assets').get() && db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM assets').get().n + original.byteLength > MAX_TOTAL_BYTES) {
      throw new Error('素材库原文件总量超过 4 GB。')
    }
    const at = new Date().toISOString()
    insert.run(digest, digest, cleanName(input.name), type.kind, type.mime, type.ext, original.byteLength,
      input.width, input.height, at, at, input.origin || '', input.source ? JSON.stringify(cleanSource(input.source)) : null,
      input.prompt ? JSON.stringify(cleanPrompt(input.prompt)) : null, JSON.stringify(tags),
      input.signature ? JSON.stringify(input.signature) : null, original, thumb)
    return { asset: detail(digest), duplicate: false }
  }
  function updateMetadata(id, patch) {
    checkId(id)
    const row = db.prepare('SELECT * FROM assets WHERE id=?').get(id)
    if (!row) throw new Error('本机找不到该素材。')
    const source = patch.source === undefined ? row.source && JSON.parse(row.source) : patch.source === null ? null : cleanSource(patch.source)
    const prompt = patch.prompt === undefined ? row.prompt && JSON.parse(row.prompt) : patch.prompt === null ? null : cleanPrompt(patch.prompt)
    if (patch.source !== undefined && patch.source !== null && !source) throw new Error('素材来源格式无效。')
    if (patch.prompt !== undefined && patch.prompt !== null && !prompt) throw new Error('素材提示词格式无效。')
    const tags = normalizeAssetTags(patch.tags === undefined ? row.tags && JSON.parse(row.tags) || [] : patch.tags)
    const name = patch.name === undefined ? row.name : cleanName(patch.name)
    update.run(new Date().toISOString(), source ? JSON.stringify(source) : null, prompt ? JSON.stringify(prompt) : null,
      JSON.stringify(tags), id)
    return detail(id)
  }
  function applyTags(ids, change) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000) throw new Error('请选择要整理的素材。')
    if (!record(change) || !Array.isArray(change.add ?? []) || !Array.isArray(change.remove ?? [])) throw new Error('标签操作格式无效。')
    const add = normalizeAssetTags(change.add ?? [])
    const remove = normalizeAssetTags(change.remove ?? [])
    if (!add.length && !remove.length) throw new Error('请至少填写一个标签。')
    const lookup = db.prepare('SELECT tags FROM assets WHERE id=?')
    return writeTags(() => {
      const updates = []
      for (const id of new Set(ids)) {
        checkId(id)
        const row = lookup.get(id)
        if (!row) throw new Error('本机找不到该素材。')
        const current = row.tags ? JSON.parse(row.tags) : []
        const next = editAssetTags(current, { add, remove })
        if (JSON.stringify(current) !== JSON.stringify(next)) updates.push([id, next])
      }
      return updates
    })
  }
  function writeTags(prepare) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const updates = prepare()
      const saveTags = db.prepare('UPDATE assets SET updated_at=?, tags=? WHERE id=?')
      const at = new Date().toISOString()
      for (const [id, next] of updates) saveTags.run(at, JSON.stringify(next), id)
      db.exec('COMMIT')
      return { updated: updates.length }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  }
  function planTagChange(change) {
    if (!record(change) || !['rename', 'merge', 'remove'].includes(change.action)) throw new Error('标签操作格式无效。')
    const { action, from } = change
    if (!text(from, 48, true)) throw new Error('请选择要管理的标签。')
    const to = action === 'remove' ? null : action === 'rename' ? newAssetTagName(change.to) : change.to
    if (action === 'merge' && !text(to, 48, true)) throw new Error('请选择要合并到的标签。')
    if (to === from) throw new Error('请选择不同的标签名。')

    const updates = []
    const examples = []
    let targetCount = 0, overlap = 0
    // Bind confirmation to the actual source and destination memberships,
    // even if another edit swaps two assets without changing either count.
    const digest = createHash('sha256').update(JSON.stringify([action, from, to]))
    for (const row of db.prepare('SELECT id,name,tags FROM assets WHERE tags IS NOT NULL ORDER BY id').iterate()) {
      const tags = JSON.parse(row.tags)
      const source = tags.includes(from)
      const target = to !== null && tags.includes(to)
      if (!source && !target) continue
      digest.update(JSON.stringify([row.id, row.name, source, target]))
      if (target) targetCount++
      if (!source) continue
      if (target) overlap++
      if (examples.length < 3) examples.push(row.name)
      // Keep the existing destination in place, or replace the source in place.
      const next = !to || target ? tags.filter(tag => tag !== from) : tags.map(tag => tag === from ? to : tag)
      updates.push([row.id, [...new Set(next)]])
    }
    if (!updates.length) throw new Error('原标签已不存在，请重新选择。')
    if (action === 'rename' && targetCount) throw new Error('新标签名已存在，请改用「合并」。')
    if (action === 'merge' && !targetCount) throw new Error('目标标签已不存在，请重新选择。')
    const preview = { action, from, to, affected: updates.length, examples, overlap,
      finalCount: to === null ? 0 : targetCount + updates.length - overlap, revision: digest.digest('hex') }
    return { preview, updates }
  }
  function previewTagChange(change) {
    return planTagChange(change).preview
  }
  function applyTagChange(change, revision) {
    return writeTags(() => {
      const { preview, updates } = planTagChange(change)
      if (revision !== preview.revision) throw new Error('标签涉及的素材已变化，请重新核对。')
      return updates
    })
  }
  function tagCounts() {
    const counts = new Map()
    for (const row of db.prepare('SELECT tags FROM assets').all()) {
      for (const tag of new Set(row.tags ? JSON.parse(row.tags) : [])) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts].map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, 'zh-CN'))
  }
  function remove(id) {
    checkId(id)
    const result = db.prepare('DELETE FROM assets WHERE id=?').run(id)
    if (!result.changes) throw new Error('本机找不到该素材。')
    return true
  }
  function asset(id, variant = 'original') {
    checkId(id)
    const column = variant === 'thumb' ? 'thumb' : 'original'
    const row = db.prepare('SELECT mime, ext, name, ' + column + ' AS bytes FROM assets WHERE id=?').get(id)
    if (!row?.bytes) throw new Error(variant === 'thumb' ? '本机缺少该素材的缩略图。' : '本机缺少该素材的原文件。')
    return { name: row.name, mime: row.mime, ext: row.ext, bytes: new Uint8Array(row.bytes) }
  }
  function presetList() {
    return db.prepare('SELECT id,kind,name,value FROM presets ORDER BY rowid').all().map(row => ({ id: row.id, ...JSON.parse(row.value) }))
  }
  function exportPack(aiPresets = []) {
    const assetsOut = db.prepare('SELECT * FROM assets ORDER BY created_at,id').all().map(row => ({
      id: row.id, sha256: row.sha256, name: row.name, kind: row.kind, mime: row.mime, ext: row.ext,
      size: row.size, width: row.width, height: row.height, createdAt: row.created_at, updatedAt: row.updated_at,
      origin: row.origin, source: row.source ? JSON.parse(row.source) : null,
      prompt: row.prompt ? JSON.parse(row.prompt) : null, tags: row.tags ? JSON.parse(row.tags) : [],
      signature: row.signature ? JSON.parse(row.signature) : null,
      hasOriginal: Boolean(row.original), hasThumb: Boolean(row.thumb), originalBytes: row.original, thumbBytes: row.thumb,
    }))
    // Local copies are also cleaned before export so an older or partially
    // written row cannot leak internal fields into a new migration pack.
    const publicPresets = [...presetList().map(({ id, ...rest }) => rest), ...(Array.isArray(aiPresets) ? aiPresets : [])]
      .map(cleanPreset).filter(Boolean)
    const unique = [...new Map(publicPresets.map(item => [item.kind + ':' + item.name, item])).values()]
    return encodeAssetPack({ assets: assetsOut, presets: unique })
  }
  function importPack(input, ai) {
    const decoded = decodeAssetPack(input)
    const at = new Date().toISOString()
    const imported = { assets: 0, presets: 0, skipped: 0, missingCredentials: [] }
    const addedModelPresets = []
    // Validate and write the separate model store first. If it rejects a
    // preset, the asset transaction has not started and both stores stay as
    // they were. A later asset failure removes only presets created here.
    if (ai) {
      for (const preset of decoded.presets) {
        try {
          const created = ai.importPreset(preset)
          if (created?.id && !created.existing && !created.skipped) addedModelPresets.push(created.id)
          if (created?.needsCredential) imported.missingCredentials.push(preset.kind + ' · ' + preset.name)
        } catch {
          const exists = db.prepare('SELECT 1 FROM presets WHERE kind=? AND name=?').get(preset.kind, preset.name)
          if (!exists) throw new Error('模型预设无法导入：' + preset.kind + ' · ' + preset.name)
          imported.missingCredentials.push(preset.kind + ' · ' + preset.name)
        }
      }
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const additions = decoded.assets.filter(item => !db.prepare('SELECT 1 FROM assets WHERE id=?').get(item.id))
      if (db.prepare('SELECT 1 FROM assets').get() &&
        db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM assets').get().n + additions.reduce((sum, item) => sum + item.size, 0) > MAX_TOTAL_BYTES) {
        throw new Error('素材库原文件总量超过 4 GB。')
      }
      for (const item of decoded.assets) {
        const existing = db.prepare('SELECT id FROM assets WHERE id=?').get(item.id)
        if (existing) {
          imported.skipped++
          if (!existing.source && item.source && !db.prepare('SELECT source FROM assets WHERE id=?').get(item.id).source) {
            update.run(at, JSON.stringify(item.source), item.prompt ? JSON.stringify(item.prompt) : null, JSON.stringify(item.tags), item.id)
          }
          continue
        }
        if (item.hasOriginal && !(item.originalBytes instanceof Uint8Array)) throw new Error('素材迁移包缺少原文件。')
        insert.run(item.id, item.sha256, item.name, item.kind, item.mime, item.ext, item.size, item.width, item.height,
          item.createdAt, item.updatedAt, item.origin, item.source ? JSON.stringify(item.source) : null,
          item.prompt ? JSON.stringify(item.prompt) : null, JSON.stringify(item.tags), item.signature ? JSON.stringify(item.signature) : null,
          item.hasOriginal ? item.originalBytes : null, item.hasThumb ? item.thumbBytes : null)
        imported.assets++
      }
      for (const preset of decoded.presets) {
        const exists = db.prepare('SELECT id FROM presets WHERE kind=? AND name=?').get(preset.kind, preset.name)
        if (!exists) {
          // decoded.presets has already passed cleanPreset/publicConnection;
          // store only that public shape in the local transfer table.
          db.prepare('INSERT INTO presets(id,kind,name,value) VALUES(?,?,?,?)').run(randomUUID(), preset.kind, preset.name, JSON.stringify(preset))
          imported.presets++
        }
        if (exists) imported.skipped++
      }
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      for (const id of addedModelPresets.reverse()) {
        try { ai?.removePreset?.(id) } catch {}
      }
      throw error
    }
    return imported
  }
  return { list, detail, add, update: updateMetadata, applyTags, tagCounts, previewTagChange, applyTagChange,
    remove, asset, exportPack, importPack, presetList, close: () => db.close() }
}
