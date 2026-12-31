import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Both NSIS targets contain a single app-64.7z payload. Extract the nested
// archive without running the installer or changing the user's Windows profile.
export function extractWindowsBuild(kind, version, directory) {
  const binary = resolve(root, 'release', 'PromptNest-' + kind + '-' + version + '-x64.exe')
  const seven = resolve(root, 'node_modules/electron-winstaller/vendor/7z-x64.exe')
  const options = { windowsHide: true, stdio: 'pipe' }
  execFileSync(seven, ['e', '-tNsis', binary, '$PLUGINSDIR\\app-64.7z', '-o' + directory], options)
  execFileSync(seven, ['x', resolve(directory, 'app-64.7z'), '-o' + directory], options)
  return resolve(directory, 'PromptNest.exe')
}
