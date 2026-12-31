import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const release = resolve(root, 'release')
const archive = resolve(release, 'PromptNest-SyncServer-0.1.0.zip')
mkdirSync(release, { recursive: true })
if (existsSync(archive)) rmSync(archive)

// The sync service intentionally ships only its server entry points and the
// shared document validator. It has no third-party runtime dependencies.
execFileSync('tar.exe', [
  '-a', '-c', '-f', archive,
  '-C', root,
  'server', 'src/domain.mjs', 'src/shot-schema.mjs', 'src/variable-rules.mjs', 'package.json'
], { stdio: 'inherit', windowsHide: true })
console.log('Created ' + archive)
