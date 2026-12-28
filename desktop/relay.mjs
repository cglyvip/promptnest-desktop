import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile, stat, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mediaLink } from '../src/agnes.mjs'
import { mediaExtension } from './inference.mjs'

const scriptDigest = '0d3ec4b542c2c0d65a3a20e2661484cc7cb63450506bfc83396e8ef799a8171d'
const digest = data => createHash('sha256').update(data).digest('hex')
const execute = promisify(execFile)

// Optional integration with the installed Agnes skill. No renderer-controlled
// executables, native paths, configuration, private key material or raw logs.
export function localRelay(home = homedir(), run = execute, expected = scriptDigest) {
  const root = join(home, '.codex')
  const script = join(root, 'skills/agnes-short-drama-video/scripts/media_relay.py')
  const config = join(root, 'agnes-short-drama-video/relay-config.local.json')
  async function load() {
    try {
      const source = await readFile(script)
      if (digest(source) !== expected) throw new Error()
      const json = await readFile(config)
      const settings = JSON.parse(json.toString('utf8'))
      const { public_base_url: base, host, username, remote_root: folder, identity_file: identity } = settings
      if (![base, host, username, folder, identity].every(value => typeof value === 'string' && value.trim())) throw new Error()
      if (!mediaLink(base) || base.includes('?') || !/^[a-z0-9][a-z0-9.-]*$/i.test(host ?? '') ||
          !/^[a-z0-9_][a-z0-9_.-]*$/i.test(username ?? '') || !/^\/[\w-]+(?:\/[\w-]+)*\/?$/.test(folder ?? '') ||
          typeof identity !== 'string' || !(await stat(identity.replace(/^~[\\/]/, home + '/'))).isFile()) throw new Error()
      return { source, base: base.replace(/\/+$/, ''), info: { origin: new URL(base).origin, revision: digest(json) } }
    } catch { throw new Error('没有找到匹配的本机中转工具和配置，请使用 HTTPS 直链。') }
  }
  return {
    async info() { return (await load()).info },
    async publish(files, revision, signal) {
      const { source, base, info } = await load()
      if (revision !== info.revision) throw new Error('中转配置已变化，请重新核对。')
      const dir = await mkdtemp(join(tmpdir(), 'promptnest-relay-'))
      try {
        const copy = join(dir, 'media_relay.py')
        await writeFile(copy, source, { signal })
        const paths = []
        for (const [index, { bytes, ext }] of files.entries()) {
          const path = join(dir, 'asset-' + index + '.' + ext)
          await writeFile(path, bytes, { signal })
          paths.push(path)
        }
        // The installed helper serializes uploads and verifies each HTTPS result.
        const { stdout } = await run('python.exe', ['-I', '-B', '-X', 'utf8', copy, '--config', config, ...paths],
          { cwd: dir, windowsHide: true, timeout: 900000, maxBuffer: 65536, signal })
        const { urls } = JSON.parse(stdout)
        if (!Array.isArray(urls) || urls.length !== files.length ||
          !urls.every(url => mediaLink(url) && new URL(url).href.startsWith(new URL(base + '/').href))) throw new Error()
        return urls
      } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
    },
  }
}
export async function publishFiles(media, relay, revision, signal) {
  const files = []
  function index(value, audio) {
    if (!(value instanceof Uint8Array)) return value
    files.push({ bytes: value, ext: mediaExtension(value, audio) })
    return files.length - 1
  }
  const first = index(media.first, false)
  const last = index(media.last, false)
  const images = (media.images || []).map(v => index(v, false))
  const audios = (media.audios || []).map(v => index(v, true))
  const urls = await relay.publish(files, revision, signal)
  signal.throwIfAborted()
  const link = key => typeof key === 'number' ? urls[key] : key
  return { first: link(first), last: link(last), images: images.map(link), audios: audios.map(link) }
}
