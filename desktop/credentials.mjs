import { randomUUID } from 'node:crypto'
import { agnesSites } from '../src/agnes.mjs'
import { encryptKey, profile } from './inference.mjs'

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

export function credentialProvider(db, vault) {
  db.exec('CREATE TABLE IF NOT EXISTS credentials (' +
    'id TEXT PRIMARY KEY, site TEXT NOT NULL, label TEXT NOT NULL, encrypted TEXT NOT NULL, UNIQUE(site, label));' +
    'CREATE TABLE IF NOT EXISTS credential_rotation (pool TEXT PRIMARY KEY, next INTEGER NOT NULL DEFAULT 0)')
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

  function save(input, previous) {
    const site = siteFor(input)
    if (input.site && site !== input.site || (input.credentialId || input.credentialIds) && !site) {
      throw new Error('站点与接口地址不符，请重新选择。')
    }
    const previousIds = idsFor(previous)
    const requestedIds = idsFor(input)
    const key = input.key?.trim()
    let selected = previous
    if (requestedIds.length) selected = resolve({ ...input, credentialIds: requestedIds, site }, requestedIds[0])
    const config = profile(input, selected, vault)
    transaction(() => {
      let stored = { ...config, revision: randomUUID() }
      if (site) {
        let ids = requestedIds.length ? requestedIds : previousIds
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
      writeProfile.run(input.kind, JSON.stringify(stored))
    })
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
    const jobs = db.prepare('SELECT summary FROM jobs').all().map(item => JSON.parse(item.summary))
    if (jobs.some(job => job.credentialId === id && !['done', 'failed'].includes(job.state))) {
      throw new Error('尚有未完成或待核实的任务使用该凭证，请先核对任务记录。')
    }
    db.prepare('DELETE FROM credentials WHERE id=?').run(id)
    return list()
  }
  return { list, add, remove, resolve, request, save }
}
