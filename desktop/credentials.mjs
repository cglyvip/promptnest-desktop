import { randomUUID } from 'node:crypto'
import { agnesSites } from '../src/agnes.mjs'
import { encryptKey, profile, publicConnection } from './inference.mjs'
import { kinds, localService } from '../src/providers.mjs'

function siteFor(config) {
  if (!['video', 'image'].includes(config?.kind)) return
  let base
  try { base = new URL(config.base).href.replace(/\/+$/, '') } catch { return }
  return Object.keys(agnesSites).find(site => agnesSites[site].base === base)
}

function idsFor(config) {
  if (Array.isArray(config?.credentialIds)) return [...new Set(config.credentialIds.filter(id => typeof id === 'string' && id))]
  return typeof config?.credentialId === 'string' && config.credentialId ? [config.credentialId] : []
}

function canUseWithoutCredential(config) {
  if (config?.encrypted || idsFor(config).length) return true
  try { return localService(config?.base) } catch { return false }
}

export function credentialProvider(db, vault) {
  const hadPresets = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='model_presets'").get()
  db.exec('CREATE TABLE IF NOT EXISTS credentials (' +
    'id TEXT PRIMARY KEY, site TEXT NOT NULL, label TEXT NOT NULL, encrypted TEXT NOT NULL, UNIQUE(site, label));' +
    'CREATE TABLE IF NOT EXISTS credential_rotation (pool TEXT PRIMARY KEY, next INTEGER NOT NULL DEFAULT 0);' +
    'CREATE TABLE IF NOT EXISTS model_presets (' +
    'id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(kind,name))')
  const rotationColumns = db.prepare('PRAGMA table_info(credential_rotation)').all().map(column => column.name)
  if (!rotationColumns.includes('pool')) {
    db.exec('ALTER TABLE credential_rotation RENAME TO credential_rotation_legacy; ' +
      'CREATE TABLE credential_rotation (pool TEXT PRIMARY KEY, next INTEGER NOT NULL DEFAULT 0)')
    for (const row of db.prepare('SELECT site, next FROM credential_rotation_legacy').all()) {
      for (const kind of ['video', 'image']) db.prepare('INSERT OR IGNORE INTO credential_rotation(pool,next) VALUES(?,?)').run(kind + ':' + row.site, row.next)
    }
    db.exec('DROP TABLE credential_rotation_legacy')
  }
  const writeProfile = db.prepare('INSERT OR REPLACE INTO profiles(kind, value) VALUES(?, ?)')
  const readCredential = db.prepare('SELECT id, site, label, encrypted FROM credentials WHERE id=?')
  const list = () => db.prepare('SELECT id, site, label FROM credentials ORDER BY rowid').all().map(row => ({ ...row }))
  const readPreset = db.prepare('SELECT * FROM model_presets WHERE id=?')
  const writePreset = db.prepare('INSERT INTO model_presets(id,kind,name,value,updated_at) VALUES(?,?,?,?,?) ' +
    'ON CONFLICT(id) DO UPDATE SET name=excluded.name,value=excluded.value,updated_at=excluded.updated_at')
  function presetList() {
    return db.prepare('SELECT id,kind,name,value,updated_at FROM model_presets ORDER BY updated_at DESC,rowid DESC').all().map(row => {
      const config = JSON.parse(row.value)
      return { id: row.id, kind: row.kind, name: row.name, protocol: config.protocol, base: config.base, model: config.model,
        hasKey: !!config.encrypted || idsFor(config).length > 0, updatedAt: row.updated_at,
        ...(config.site ? { site: config.site, credentialIds: idsFor(config) } : {}) }
    })
  }
  // Migration packs only carry the public connection shape. Keys, ciphertext,
  // credential references and local availability flags stay on this device.
  function exportPresets() {
    return db.prepare('SELECT kind,name,value FROM model_presets ORDER BY kind,rowid').all().map(row => {
      const config = JSON.parse(row.value)
      return {
        kind: row.kind, name: row.name, protocol: config.protocol, base: config.base, model: config.model,
        ...(config.path ? { path: config.path } : {}),
        ...(config.site ? { site: config.site } : {}),
      }
    })
  }
  function presetName(value, raw = '') {
    if (typeof value !== 'string') throw new Error('请填写模型配置名称。')
    const name = value.trim()
    if (!name || name.length > 48 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || raw && name.includes(raw)) {
      throw new Error('模型配置名称请填写 1 至 48 个字，不能包含密钥、换行或控制字符。')
    }
    return name
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function insert(site, encrypted, title = '', fallback = '', raw = '') {
    if (typeof site !== 'string' || !Object.hasOwn(agnesSites, site)) throw new Error('请选择 Agnes 站点。')
    if (typeof title !== 'string') throw new Error('请填写凭证名称。')
    let label = title.trim()
    const used = db.prepare('SELECT 1 FROM credentials WHERE site=? AND label=?')
    if (!label && fallback) {
      label = fallback
      for (let i = 2; used.get(site, label); i++) label = fallback + ' ' + i
    }
    if (!label || label.length > 48 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) || raw && label.includes(raw)) {
      throw new Error('凭证名称请填写 1 至 48 个字，不能包含密钥、换行或控制字符。')
    }
    if (used.get(site, label)) throw new Error('该站点已有同名凭证，请更换名称。')
    const id = randomUUID()
    db.prepare('INSERT INTO credentials(id,site,label,encrypted) VALUES(?,?,?,?)').run(id, site, label, encrypted)
    return { id, site, label }
  }
  function poolBinding(config, site, ids) {
    const { encrypted, credentialLabel, credentialId, ...rest } = config
    return { ...rest, site, credentialIds: ids, credentialId: ids[0] }
  }
  function resolve(config, credentialId) {
    const ids = idsFor(config)
    if (!ids.length) return config
    const id = credentialId || ids[0]
    if (!ids.includes(id)) throw new Error('凭证不在当前接口的轮换池中。')
    const row = readCredential.get(id)
    if (!row || siteFor(config) !== row.site || config.site !== row.site) {
      throw new Error('凭证已移除或与所选站点不符，请重新选择。')
    }
    return { ...config, credentialId: row.id, credentialLabel: row.label, encrypted: row.encrypted,
      credentialIds: ids }
  }
  function request(config) {
    const ids = idsFor(config)
    if (!ids.length) return config
    const site = siteFor(config)
    if (!site) throw new Error('Agnes 接口缺少有效站点。')
    const pool = config.kind + ':' + site
    return transaction(() => {
      const row = db.prepare('SELECT next FROM credential_rotation WHERE pool=?').get(pool)
      const index = row ? Number(row.next) % ids.length : 0
      db.prepare('INSERT INTO credential_rotation(pool,next) VALUES(?,?) ON CONFLICT(pool) DO UPDATE SET next=excluded.next')
        .run(pool, index + 1)
      return resolve(config, ids[index])
    })
  }

  // Migrate the 0.6 single-key shape without decrypting or exposing ciphertext.
  const legacy = db.prepare('SELECT kind, value FROM profiles').all().map(row => ({ kind: row.kind, ...JSON.parse(row.value) }))
    .filter(config => config.encrypted && !idsFor(config).length && siteFor(config))
  if (legacy.length) transaction(() => {
    for (const config of legacy) {
      const label = config.kind === 'video' ? '原视频接口' : '原图片接口'
      const record = insert(siteFor(config), config.encrypted, '', label)
      writeProfile.run(config.kind, JSON.stringify(poolBinding(config, record.site, [record.id])))
    }
  })
  // Preserve existing model/key pairs once when upgrading from the single-profile schema.
  if (!hadPresets) transaction(() => {
    for (const row of db.prepare('SELECT kind,value FROM profiles').all()) {
      const config = JSON.parse(row.value)
      const id = randomUUID()
      const name = (kinds[row.kind] + ' · ' + config.model).slice(0, 48)
      const stored = { ...config, presetId: id, presetName: name }
      writePreset.run(id, row.kind, name, JSON.stringify(stored), Date.now())
      writeProfile.run(row.kind, JSON.stringify(stored))
    }
  })

  function store(input, previous, preset) {
    const site = siteFor(input)
    if (input.site && site !== input.site || (input.credentialId || input.credentialIds) && !site) {
      throw new Error('站点与接口地址不符，请重新选择。')
    }
    const previousIds = site && siteFor(previous) === site ? idsFor(previous) : []
    const requestedIds = idsFor(input)
    const hasSelection = Array.isArray(input.credentialIds) || typeof input.credentialId === 'string'
    const key = input.key?.trim()
    let selected = previous
    if (requestedIds.length) selected = resolve({ ...input, credentialIds: requestedIds, site }, requestedIds[0])
    const config = profile(input, selected, vault)
    return transaction(() => {
      let stored = { ...config, revision: randomUUID() }
      if (site) {
        let ids = hasSelection ? requestedIds : previousIds
        if (key) {
          const record = insert(site, config.encrypted, input.credentialLabel,
            input.kind === 'video' ? '视频密钥' : '图片密钥', key)
          ids = [...new Set([...ids, record.id])]
        }
        if (!ids.length) throw new Error('请至少选择一个轮换凭证，或填写新的 API 密钥。')
        for (const id of ids) {
          const row = readCredential.get(id)
          if (!row || row.site !== site) throw new Error('轮换池中含有其他站点的凭证。')
        }
        stored = poolBinding(stored, site, ids)
      }
      if (preset) {
        stored = { ...stored, presetId: preset.id, presetName: preset.name }
        writePreset.run(preset.id, input.kind, preset.name, JSON.stringify(stored), Date.now())
      }
      writeProfile.run(input.kind, JSON.stringify(stored))
      return stored
    })
  }
  function save(input, previous) {
    const row = previous?.presetId && readPreset.get(previous.presetId)
    if (input.presetId && (!row || row.id !== input.presetId || row.kind !== input.kind)) {
      throw new Error('模型配置已变化，请重新选择后保存。')
    }
    return store(input, previous, row ? { id: row.id, name: row.name } : null)
  }
  function savePreset(input, previous) {
    if (!Object.hasOwn(kinds, input.kind)) throw new Error('未知的接口类型。')
    const name = presetName(input.presetName, input.key?.trim())
    const existing = input.presetId ? readPreset.get(input.presetId) : null
    if (input.presetId && (!existing || existing.kind !== input.kind)) throw new Error('找不到该类型的模型配置。')
    const collision = db.prepare('SELECT id FROM model_presets WHERE kind=? AND name=?').get(input.kind, name)
    if (collision && collision.id !== existing?.id) throw new Error('已有同名模型配置，请换一个名称。')
    const count = db.prepare('SELECT COUNT(*) AS count FROM model_presets WHERE kind=?').get(input.kind).count
    if (!existing && count >= 50) throw new Error('每种类型最多保存 50 套配置，请先删除不再使用的配置。')
    const prior = existing ? resolve(JSON.parse(existing.value)) : previous
    return store(input, prior, { id: existing?.id || randomUUID(), name })
  }
  function usePreset(id) {
    const row = typeof id === 'string' && readPreset.get(id)
    if (!row) throw new Error('找不到该模型配置。')
    const config = JSON.parse(row.value)
    if (!canUseWithoutCredential(config)) throw new Error('请先为这套模型配置填写本机 API 密钥并保存。')
    resolve(config) // Validate credential references before replacing the active configuration.
    const stored = { ...config, presetId: row.id, presetName: row.name, revision: randomUUID() }
    writeProfile.run(row.kind, JSON.stringify(stored))
    return stored
  }
  function removePreset(id) {
    const row = typeof id === 'string' && readPreset.get(id)
    if (!row) throw new Error('找不到该模型配置。')
    return transaction(() => {
      const current = db.prepare('SELECT value FROM profiles WHERE kind=?').get(row.kind)
      if (current) {
        const config = JSON.parse(current.value)
        if (config.presetId === id) {
          const { presetId, presetName, ...rest } = config
          writeProfile.run(row.kind, JSON.stringify({ ...rest, revision: randomUUID() }))
        }
      }
      db.prepare('DELETE FROM model_presets WHERE id=?').run(id)
      return presetList()
    })
  }
  // Asset packs carry public connection metadata only. A local credential must
  // be chosen explicitly before an imported preset becomes usable.
  function importPreset(input) {
    if (!input || !Object.hasOwn(kinds, input.kind) || typeof input.name !== 'string' || !input.name.trim()) {
      throw new Error('导入的模型预设无效。')
    }
    const name = presetName(input.name)
    const existing = db.prepare('SELECT id FROM model_presets WHERE kind=? AND name=?').get(input.kind, name)
    if (existing) {
      const config = JSON.parse(existing.value)
      return { id: existing.id, needsCredential: !canUseWithoutCredential(config), existing: true }
    }
    const count = db.prepare('SELECT COUNT(*) AS count FROM model_presets WHERE kind=?').get(input.kind).count
    if (count >= 50) return { needsCredential: false, skipped: true }
    const config = publicConnection(input)
    const id = randomUUID()
    writePreset.run(id, input.kind, name, JSON.stringify(config), Date.now())
    return { id, needsCredential: true }
  }
  function add({ site, label, key }) {
    if (typeof key !== 'string' || !key.trim()) throw new Error('请填写 API 密钥。')
    return transaction(() => insert(site, encryptKey(key, vault), label, 'Agnes key', key.trim()))
  }
  function remove(id) {
    const row = typeof id === 'string' && readCredential.get(id)
    if (!row) throw new Error('找不到该凭证。')
    const profiles = db.prepare('SELECT value FROM profiles').all().map(item => JSON.parse(item.value))
    if (profiles.some(config => idsFor(config).includes(id))) {
      throw new Error('当前接口正在使用该凭证，请先从轮换池移除或清除接口。')
    }
    const presets = db.prepare('SELECT value FROM model_presets').all().map(item => JSON.parse(item.value))
    if (presets.some(config => idsFor(config).includes(id))) {
      throw new Error('已保存的模型配置正在使用该凭证，请先更新或删除对应配置。')
    }
    const jobs = db.prepare('SELECT summary FROM jobs').all().map(item => JSON.parse(item.summary))
    if (jobs.some(job => job.credentialId === id && !['done', 'failed'].includes(job.state))) {
      throw new Error('尚有未完成或待核实的任务使用该凭证，请先核对任务记录。')
    }
    db.prepare('DELETE FROM credentials WHERE id=?').run(id)
    return list()
  }
  return { list, add, remove, resolve, request, save, presetList, exportPresets, savePreset, usePreset, removePreset, importPreset }
}
