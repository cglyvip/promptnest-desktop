import { randomUUID } from 'node:crypto'
import { agnesSites } from '../src/agnes.mjs'
import { encryptKey, profile } from './inference.mjs'

// Only exact official image/video bases participate in shared credentials.
function siteFor(config) {
  if (!['video', 'image'].includes(config.kind)) return
  let base
  try { base = new URL(config.base).href.replace(/\/+$/, '') } catch { return }
  return Object.keys(agnesSites).find(site => agnesSites[site].base === base)
}

export function credentialProvider(db, vault) {
  db.exec('CREATE TABLE IF NOT EXISTS credentials (' +
    'id TEXT PRIMARY KEY, site TEXT NOT NULL, label TEXT NOT NULL, encrypted TEXT NOT NULL, UNIQUE(site, label))')
  const writeProfile = db.prepare('INSERT OR REPLACE INTO profiles(kind, value) VALUES(?, ?)')
  const readCredential = db.prepare('SELECT site, label, encrypted FROM credentials WHERE id=?')
  const list = () => db.prepare('SELECT id, site, label FROM credentials ORDER BY rowid').all().map(row => ({ ...row }))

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
  function bind(config, credential) {
    const { encrypted, ...rest } = config
    return { ...rest, site: credential.site, credentialId: credential.id }
  }

  // Move 0.6.0 ciphertext without decrypting it or changing profile revisions.
  const legacy = db.prepare('SELECT value FROM profiles').all().map(row => JSON.parse(row.value))
    .filter(config => config.encrypted && !config.credentialId && siteFor(config))
  if (legacy.length) transaction(() => {
    for (const config of legacy) {
      const label = config.kind === 'video' ? '原视频接口' : '原图片接口'
      const record = insert(siteFor(config), config.encrypted, '', label)
      writeProfile.run(config.kind, JSON.stringify(bind(config, record)))
    }
  })
  function resolve(config) {
    if (!config?.credentialId) return config
    const row = typeof config.credentialId === 'string' && readCredential.get(config.credentialId)
    if (!row || siteFor(config) !== row.site || config.site !== row.site) {
      throw new Error('凭证已移除或与所选站点不符，请重新选择。')
    }
    return { ...config, credentialLabel: row.label, encrypted: row.encrypted }
  }
  function save(input, previous) {
    const site = siteFor(input)
    if (input.site && site !== input.site || input.credentialId && !site) {
      throw new Error('站点与接口地址不符，请重新选择。')
    }
    const selected = input.credentialId
      ? resolve({ kind: input.kind, base: input.base, site, credentialId: input.credentialId }) : previous
    const config = profile(input, selected, vault)
    transaction(() => {
      let stored = { ...config, revision: randomUUID() }
      if (site) {
        const key = input.key?.trim()
        const credential = key
          ? insert(site, config.encrypted, input.credentialLabel, input.kind === 'video' ? '视频密钥' : '图片密钥', key)
          : { id: selected?.credentialId, site: selected?.site }
        if (!credential.id || credential.site !== site) throw new Error('请为此站点选择凭证或填写 API 密钥。')
        stored = bind(stored, credential)
      }
      writeProfile.run(input.kind, JSON.stringify(stored))
    })
  }
  function add({ site, label, key }) {
    if (typeof key !== 'string' || !key.trim()) throw new Error('请填写 API 密钥。')
    return insert(site, encryptKey(key, vault), label, '', key.trim())
  }
  function remove(id) {
    if (typeof id !== 'string' || !readCredential.get(id)) throw new Error('找不到该凭证。')
    if (db.prepare("SELECT 1 FROM profiles WHERE json_extract(value, '$.credentialId')=?").get(id)) {
      throw new Error('当前接口正在使用该凭证，请先切换或清除接口。')
    }
    if (db.prepare("SELECT 1 FROM jobs WHERE json_extract(summary, '$.credentialId')=? " +
      "AND json_extract(summary, '$.state') NOT IN ('done','failed')").get(id)) {
      throw new Error('尚有未完成或待核实的任务使用该凭证，请先核对任务记录。')
    }
    db.prepare('DELETE FROM credentials WHERE id=?').run(id)
    return list()
  }
  return { list, add, remove, resolve, save }
}
