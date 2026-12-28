import assert from 'node:assert/strict'
import { cp, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'

// Keep the original release intact. Only the temporary runtime has a test
// entry point, which installs the pipe dispatcher before loading app.asar.
export async function stageRuntime(box, packaged, archive) {
  assert.ok(existsSync(archive), 'The unpacked release must include resources/app.asar')
  const source = resolve(dirname(packaged))
  const runtime = box.path('runtime')
  await cp(source, runtime, {
    recursive: true,
    filter: path => dirname(path) !== source || basename(path) !== 'resources',
  })
  const entry = join(runtime, 'resources/app')
  await mkdir(entry, { recursive: true })
  await writeFile(join(entry, 'package.json'), JSON.stringify({ name: 'promptnest-qa', main: 'index.cjs' }))
  await writeFile(join(entry, 'index.cjs'), 'require(' + JSON.stringify(resolve('tests/fixture.cjs')) + ')')
  process.env.PROMPTNEST_PACKAGE = join(runtime, basename(packaged))
}

export async function createCertificate(box) {
  const gitSSL = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
  const certPath = box.path('temporary.crt')
  const keyPath = box.path('temporary.key')
  execFileSync(existsSync(gitSSL) ? gitSSL : 'openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=promptnest.test', '-addext', 'subjectAltName=DNS:promptnest.test',
    '-out', certPath, '-keyout', keyPath,
  ], { windowsHide: true, stdio: 'ignore' })
  const key = await readFile(keyPath)
  await unlink(keyPath)
  return { cert: await readFile(certPath), key }
}
