const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard, safeStorage, session } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { writeFile, rename, unlink } = require('node:fs/promises')
const { randomUUID } = require('node:crypto')

const html = path.join(__dirname, '..', 'dist', 'index.html')
const dataDirectory = app.commandLine.getSwitchValue('user-data-dir')
app.setPath('userData', dataDirectory ? path.resolve(dataDirectory) : path.join(app.getPath('appData'), 'PromptNest'))
app.setAppUserModelId('com.promptnest.desktop')

let win
let store
let sync
let models
let selectedFolder

async function launch() {
  const { openLocal } = await import('./storage.mjs')
  const { synchronizer } = await import('./sync.mjs')
  const { change, view } = await import('../src/actions.mjs')
  const { MAX_BACKUP_BYTES } = await import('../src/domain.mjs')
  const { makeBackup } = await import('../src/workspace.mjs')
  const { generation } = await import('./generation.mjs')
  store = openLocal(path.join(app.getPath('userData'), 'library.sqlite'))
  const snapshot = () => ({ ...view(store.state), status: sync.status(), desktop: true })
  let lastView
  function publish() {
    if (!win || win.isDestroyed()) return
    const value = snapshot()
    const unchanged = lastView && value.usage === lastView.usage &&
      value.documents.length === lastView.documents.length &&
      value.documents.every((doc, index) => doc === lastView.documents[index])
    win.webContents.send('library:snapshot', unchanged ? { status: value.status } : value)
    lastView = value
  }
  sync = synchronizer(store, safeStorage, publish)

  function handle(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== win.webContents || event.senderFrame?.url !== pathToFileURL(html).href) {
        throw new Error('无效的页面请求。')
      }
      return handler(...args)
    })
  }
  handle('library:read', snapshot)
  // Open the local generation store lazily so a damaged file cannot block
  // access to prompts or backups. No raw HTTP or filesystem IPC surface.
  function localModels() {
    return models ??= generation(path.join(app.getPath('userData'), 'generation.sqlite'), safeStorage, (id, error) => {
      if (win && !win.isDestroyed()) win.webContents.send('models:changed', id, error)
    })
  }
  for (const action of ['configList', 'relayInfo', 'credentials', 'addCredential', 'removeCredential',
    'presets', 'savePreset', 'usePreset', 'removePreset',
    'save', 'clear', 'models', 'submit', 'history', 'detail', 'asset', 'stop', 'resume', 'remove']) {
    handle('models:' + action, (...args) => localModels()[action](...args))
  }
  handle('models:export', async id => {
    const { ext, bytes } = localModels().asset(id)
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出生成结果', defaultPath: 'PromptNest-' + id.slice(0, 8) + '.' + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (canceled) return false
    if (path.extname(filePath).toLowerCase() !== '.' + ext) throw new Error('请选择正确的文件扩展名。')
    return saveFile(filePath, bytes)
  })
  handle('library:change', command => {
    const { state, ...result } = change(store.state, command)
    store.commit(state)
    publish()
    if (command.action !== 'use') sync.schedule()
    return result
  })
  handle('library:copy', value => {
    if (typeof value !== 'string' || !value) throw new Error('没有可以复制的内容。')
    clipboard.writeText(value)
  })
  async function saveFile(filePath, content) {
    const temporary = filePath + '.' + randomUUID() + '.part'
    await writeFile(temporary, content, { flag: 'wx', flush: true })
    try { await rename(temporary, filePath) }
    catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
    return true
  }
  handle('frame:save', async (bytes, name) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > 150 * 1024 * 1024 ||
        !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      throw new Error('图片格式无效或超过 150 MB。')
    }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出原尺寸 PNG', defaultPath: name === 'first' ? '首帧.png' : '尾帧.png',
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })
    if (canceled) return false
    if (path.extname(filePath).toLowerCase() !== '.png') throw new Error('请选择 PNG 文件。')
    return saveFile(filePath, bytes)
  })
  handle('library:export', async (format, text) => {
    const types = { json: 'JSON 备份', md: 'Markdown', csv: 'CSV 表格' }
    if (!Object.hasOwn(types, format)) throw new Error('不支持的导出格式。')
    const content = format === 'json' ? JSON.stringify(makeBackup(store.state)) : text
    if (format === 'json' && Buffer.byteLength(content) > MAX_BACKUP_BYTES) throw new Error('备份超过 64 MB，无法在当前版本完整恢复。')
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出' + types[format], defaultPath: 'PromptNest-' + new Date().toISOString().slice(0, 10) + '.' + format,
      filters: [{ name: types[format], extensions: [format] }],
    })
    if (canceled) return false
    if (path.extname(filePath).toLowerCase() !== '.' + format) throw new Error('请选择正确的文件扩展名。')
    return saveFile(filePath, content)
  })
  handle('sync:choose-folder', async () => {
    const result = await dialog.showOpenDialog(win, { title: '选择同步文件夹', properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled) return null
    selectedFolder = result.filePaths[0]
    return selectedFolder
  })
  async function connectionResult(action) {
    try { return await action() }
    catch (cause) {
      if (cause.unavailable) return { unavailable: true, message: cause.message }
      throw cause
    }
  }
  handle('sync:configure', settings => {
    if (settings.mode === 'folder' && (!settings.folder || ![selectedFolder, store.config.folder].includes(settings.folder))) {
      throw new Error('请重新选择同步目录。')
    }
    return connectionResult(() => sync.configure(settings))
  })
  handle('sync:run', sync.run)
  handle('sync:test-webdav', settings => connectionResult(() => sync.testWebdav(settings)))

  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  win = new BrowserWindow({
    title: 'PromptNest', width: 1400, height: 900, minWidth: 960, minHeight: 640,
    backgroundColor: '#faf9f7', show: false, icon: path.join(__dirname, 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.once('ready-to-show', () => win.show())
  await win.loadFile(html)
  sync.schedule(250)
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    models?.close()
    sync?.close()
    store?.close()
  })
  app.whenReady().then(launch).catch(error => {
    dialog.showErrorBox('PromptNest 启动失败', error.message)
    app.quit()
  })
}
