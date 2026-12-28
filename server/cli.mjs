import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createSyncServer } from './service.mjs'

const directory = process.env.PROMPTNEST_DATA || join(homedir(), '.promptnest-server')
const host = process.env.PROMPTNEST_HOST || '127.0.0.1'
const port = Number(process.env.PROMPTNEST_PORT || 39721)
const secretFile = process.env.PROMPTNEST_SECRET_FILE || join(directory, 'access.key')
mkdirSync(directory, { recursive: true, mode: 0o700 })
if (process.argv.includes('--init')) {
  if (existsSync(secretFile)) throw new Error('同步密钥文件已存在，请直接启动服务。')
  writeFileSync(secretFile, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 })
  console.log('已创建同步密钥文件。请在设备上使用文件中的密钥，然后运行 npm run sync。')
  process.exit(0)
}
const secret = process.env.PROMPTNEST_SECRET || (existsSync(secretFile) && readFileSync(secretFile, 'utf8').trim())
if (!secret) throw new Error('请先运行 npm run sync:init 初始化同步密钥。')
const server = createSyncServer({ filename: join(directory, 'sync.sqlite'), secret })
server.listen(port, host, () => console.log('PromptNest 同步服务已启动，监听 ' + host + ' 端口 ' + port))
process.on('SIGINT', () => server.close())
process.on('SIGTERM', () => server.close())
