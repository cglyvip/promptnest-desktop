import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_VERSION, isDocument, isId } from '../src/domain.mjs'
import { createWorkspace } from '../src/workspace.mjs'

const tables = ['known', 'pending', 'usage']

function metadata(state, config) {
  const { cursor, flight, serverId, lastSyncAt } = state.replica
  return { version: state.version, cursor, flight, serverId, lastSyncAt, config }
}

export function openLocal(filename, options) {
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=4000;')
  db.exec('CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS items(bucket TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(bucket,id));')
  const saveMeta = db.prepare('INSERT OR REPLACE INTO meta VALUES(1,?)')
  const upsert = db.prepare('INSERT OR REPLACE INTO items VALUES(?,?,?)')
  const remove = db.prepare('DELETE FROM items WHERE bucket=? AND id=?')
  const saved = db.prepare('SELECT value FROM meta WHERE id=1').get()
  let state
  let config = { mode: 'local' }
  if (saved) {
    const meta = JSON.parse(saved.value)
    if (meta.version !== SCHEMA_VERSION) throw new Error('本地数据库版本不兼容，请使用对应或更新版本的 PromptNest。')
    config = meta.config
    const { cursor, flight, lastSyncAt, serverId } = meta
    state = createWorkspace({ examples: false })
    Object.assign(state.replica, { cursor, flight, lastSyncAt, serverId })
    for (const row of db.prepare('SELECT * FROM items').iterate()) {
      const value = JSON.parse(row.value)
      if (!tables.includes(row.bucket) || !isId(row.id) ||
          (row.bucket !== 'usage' && (!isDocument(value.doc) || value.doc.id !== row.id))) {
        throw new Error('本地数据库中有损坏的记录，请先备份数据库。')
      }
      const bucket = row.bucket === 'usage' ? state.usage : state.replica[row.bucket]
      bucket[row.id] = value
    }
  }

  function commit(next, nextConfig = config) {
    if (state === next && config === nextConfig) return
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of tables) {
        const before = (table === 'usage' ? state?.usage : state?.replica[table]) ?? {}
        const after = table === 'usage' ? next.usage : next.replica[table]
        if (before === after) continue
        for (const id of Object.keys(before)) if (!Object.hasOwn(after, id)) remove.run(table, id)
        for (const id of Object.keys(after)) {
          if (before[id] !== after[id]) upsert.run(table, id, JSON.stringify(after[id]))
        }
      }
      saveMeta.run(JSON.stringify(metadata(next, nextConfig)))
      db.exec('COMMIT')
      state = next
      config = nextConfig
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  if (!state) commit(createWorkspace(options))
  return { get state() { return state }, get config() { return config }, commit, close: () => db.close() }
}

