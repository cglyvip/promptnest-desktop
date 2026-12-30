import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, normalize, relative } from 'node:path'
import { extractFile, listPackage, statFile } from '@electron/asar'
import { sandbox } from './launch.mjs'
import { extractWindowsBuild } from './windows-package.mjs'

const box = await sandbox()
const dir = 'release/win-unpacked'
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const asar = join(dir, 'resources/app.asar')
async function fileList(root) {
  return (await readdir(root, { withFileTypes: true, recursive: true }))
    .filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name))).sort()
}
try {
  const manifest = JSON.parse(extractFile(asar, 'package.json'))
  assert.equal(manifest.version, pkg.version)
  assert.equal(manifest.main, pkg.main)
  assert.deepEqual(manifest.dependencies, pkg.dependencies)
  const files = listPackage(asar).map(name => normalize(name.slice(1))).filter(name => !statFile(asar, name).files)
  assert.ok(files.includes(normalize('src/shot-schema.mjs')))
  assert.ok(files.includes(normalize('desktop/webdav.mjs')))
  for (const file of ['desktop/generation.mjs', 'desktop/inference.mjs', 'desktop/relay.mjs', 'desktop/assets.mjs',
    'src/providers.mjs', 'src/agnes.mjs', 'src/variable-rules.mjs', 'src/quick-call.mjs', 'src/json-schema.mjs']) {
    assert.ok(files.includes(normalize(file)), file)
  }
  assert.ok(!files.some(name => name.startsWith(normalize('tests/')) || /\.(sqlite|py|pem|key)$|relay-config|\.local\.json/i.test(name)))
  assert.ok(files.includes(normalize('node_modules/sax/lib/sax.js')))
  assert.ok(files.includes(normalize('node_modules/sax/LICENSE.md')))
  let manifests = 0
  for (const name of files) {
    const packed = extractFile(asar, name)
    const source = await readFile(name)
    if (name === 'package.json' || name.endsWith(normalize('/package.json'))) {
      // electron-builder removes dev scripts and dependencies from manifests.
      const actual = JSON.parse(packed)
      const original = JSON.parse(source)
      for (const key of ['name', 'version', 'main', 'license', 'dependencies', 'type']) {
        assert.deepEqual(actual[key], original[key], name + ' ' + key)
      }
      manifests++
    } else assert.ok(packed.equals(source), name)
  }
  console.log('PASS app.asar ' + manifests + ' runtime manifests and ' + (files.length - manifests) + ' files match source and production build')
  const entries = await fileList(dir)
  const expected = new Set([...entries, normalize('resources/elevate.exe')])
  for (const kind of ['Portable', 'Setup']) {
    const target = box.path(kind)
    extractWindowsBuild(kind, pkg.version, target)
    const contents = (await fileList(target)).filter(name => name !== 'app-64.7z')
    assert.deepEqual(contents, [...expected].sort())
    for (const name of entries) {
      const actual = await readFile(join(target, name))
      assert.ok(actual.equals(await readFile(join(dir, name))), kind + ' differs at ' + name)
    }
    console.log('PASS ' + kind + ' ' + pkg.version + ': ' + entries.length + ' unpacked files match byte-for-byte')
  }
  const helper = normalize('resources/elevate.exe')
  assert.ok((await readFile(join(box.path('Portable'), helper))).equals(await readFile(join(box.path('Setup'), helper))))
  console.log('PASS identical file sets including the packaged elevation helper')
} finally { await box.clean() }
