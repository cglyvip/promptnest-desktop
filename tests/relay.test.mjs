import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, readFile, rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { test } from 'node:test'
import { localRelay, publishFiles } from '../desktop/relay.mjs'

test('Local relay preview binds a validated target and a specific script, with transient numbered files only', async t => {
  const home = await mkdtemp(join(tmpdir(), 'promptnest-test-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const tools = join(home, '.codex/skills/agnes-short-drama-video/scripts')
  const settings = join(home, '.codex/agnes-short-drama-video')
  await mkdir(tools, { recursive: true })
  await mkdir(settings, { recursive: true })
  const script = join(tools, 'media_relay.py')
  const config = join(settings, 'relay-config.local.json')
  const source = '# inert test only'
  const expected = createHash('sha256').update(source).digest('hex')
  await writeFile(script, source)
  const sample = { host: 'storage.test', username: 'sample', remote_root: '/var/lib/ai-media',
    public_base_url: 'https://cdn.test/files', identity_file: script }
  const save = changes => writeFile(config, JSON.stringify({ ...sample, ...changes }))
  await save()
  const png = await readFile('src/mark.png')
  const urls = ['https://cdn.test/files/first.png', 'https://cdn.test/files/last.png']
  const signal = new AbortController().signal
  let calls = 0, temp, wrong = false
  const run = async (file, args, opts) => {
    calls++
    assert.equal(file, 'python.exe')
    assert.ok(opts.windowsHide && opts.signal === signal)
    temp = opts.cwd
    assert.deepEqual(args.slice(0, 4), ['-I', '-B', '-X', 'utf8'])
    assert.equal(await readFile(args[4], 'utf8'), source)
    assert.deepEqual(args.slice(5, 7), ['--config', config])
    assert.deepEqual(args.slice(7).map(item => basename(item)), ['asset-0.png', 'asset-1.png'])
    for (const item of args.slice(7)) assert.ok(png.equals(await readFile(item)))
    return { stdout: JSON.stringify({ urls: wrong ? urls.map(url => url.replace('cdn.', 'other.')) : urls }) }
  }
  await assert.rejects(localRelay(home, run).info(), /没有找到/)
  const relay = localRelay(home, run, expected)
  const preview = await relay.info()
  assert.equal(preview.origin, 'https://cdn.test')
  assert.deepEqual(Object.keys(preview).sort(), ['origin', 'revision'])
  const send = () => publishFiles({ first: png, last: png }, relay, preview.revision, signal)
  await save({ host: 'changed.test' })
  await assert.rejects(send(), /变化/)
  await save({ remote_root: '/bad/../root' })
  await assert.rejects(send(), /没有找到/)
  assert.equal(calls, 0)
  await save()
  assert.deepEqual(await send(), { first: urls[0], last: urls[1], images: [], audios: [] })
  assert.ok(!existsSync(temp))
  wrong = true
  await assert.rejects(send())
  assert.ok(!existsSync(temp))
  assert.equal(calls, 2)
})
