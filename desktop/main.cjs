const { app, BrowserWindow, Menu, ipcMain, dialog, clipboard, safeStorage, session, Tray, globalShortcut, nativeImage } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { writeFile, rename, unlink, readFile: readFileAsync } = require('node:fs/promises')
const { randomUUID } = require('node:crypto')

const html = path.join(__dirname, '..', 'dist', 'index.html')
const dataDirectory = app.commandLine.getSwitchValue('user-data-dir')
app.setPath('userData', dataDirectory ? path.resolve(dataDirectory) : path.join(app.getPath('appData'), 'PromptNest'))
app.setAppUserModelId('com.promptnest.desktop')

let win
let store
let sync
let models
let assets
let selectedFolder
let tray
let quickEntries = []
let quickShortcut = ''
let quickShortcutError = ''
const quickSettingsFile = () => path.join(app.getPath('userData'), 'quick-call.json')
let quickShortcutReady = false

function registerQuickShortcut(shortcut) {
  quickShortcut = ''
  quickShortcutError = ''
  if (!shortcut) return
  try {
    const ok = globalShortcut.register(shortcut, () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); win.webContents.send('quick:focus') } })
    if (ok) quickShortcut = shortcut
    else quickShortcutError = '这个快捷键已被其他程序占用。'
  } catch { quickShortcutError = '快捷键格式无效。' }
}

async function loadQuickSettings() {
  if (quickShortcutReady) return
  quickShortcutReady = true
  try {
    const saved = JSON.parse(await readFileAsync(quickSettingsFile(), 'utf8'))
    if (typeof saved.shortcut === 'string' && /^[A-Za-z0-9+]+$/.test(saved.shortcut)) registerQuickShortcut(saved.shortcut)
  } catch {}
}

async function saveQuickSettings() {
  try { await writeFile(quickSettingsFile(), JSON.stringify({ shortcut: quickShortcut }), 'utf8') } catch {}
}

// Rebuild the tray menu from the current quick-call entries. Entries are
// rendered from saved templates and default values only; nothing here can
// reach a model service.
function refreshQuickTray() {
  if (!tray) return
  const items = quickEntries.length
    ? quickEntries.map(entry => ({
        label: entry.title.length > 40 ? entry.title.slice(0, 40) + '…' : entry.title,
        click: () => { clipboard.writeText(entry.text); notifyQuick('已复制：' + entry.title) },
      }))
    : [{ label: '还没有快速调用提示词', enabled: false }]
  tray.setContextMenu(Menu.buildFromTemplate([
    ...items,
    { type: 'separator' },
    { label: '打开 PromptNest', click: () => { if (win && !win.isDestroyed()) { win.show(); win.focus() } } },
    { label: '退出', click: () => app.quit() },
  ]))
}

function notifyQuick(message) {
  if (win && !win.isDestroyed()) win.webContents.send('quick:copied', message)
}

function installQuickTray() {
  if (tray || !app.isPackaged && process.env.PROMPTNEST_TEST_PIPE) return
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.ico'))
    tray = new Tray(icon)
    tray.setToolTip('PromptNest 快速调用')
    tray.on('click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus() } })
    refreshQuickTray()
  } catch { tray = null }
}

async function launch() {
  const { openLocal } = await import('./storage.mjs')
  const { synchronizer } = await import('./sync.mjs')
  const { change, view } = await import('../src/actions.mjs')
  const { MAX_BACKUP_BYTES } = await import('../src/domain.mjs')
  const { makeBackup } = await import('../src/workspace.mjs')
  const { generation } = await import('./generation.mjs')
  const { assets: openAssets } = await import('./assets.mjs')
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
    refreshQuickCall().catch(() => {})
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
  async function refreshQuickCall() {
    const { quickCallEntries } = await import('../src/quick-call.mjs')
    quickEntries = quickCallEntries(store.state)
    refreshQuickTray()
    return quickEntries
  }
  handle('quick:list', refreshQuickCall)
  handle('quick:copy', async id => {
    const list = await refreshQuickCall()
    const entry = list.find(item => item.id === id)
    if (!entry) throw new Error('这条提示词已不在快速调用中。')
    clipboard.writeText(entry.text)
    const { change: applyChange } = await import('../src/actions.mjs')
    const { state } = applyChange(store.state, { action: 'use', id })
    store.commit(state)
    publish()
    return entry.title
  })
  handle('quick:settings', settings => {
    if (settings.shortcut !== undefined) {
      const next = typeof settings.shortcut === 'string' ? settings.shortcut.trim() : ''
      if (next && !/^[A-Za-z0-9+]+$/.test(next)) throw new Error('快捷键格式无效，例如 CommandOrControl+Shift+F9。')
      if (quickShortcut) globalShortcut.unregister(quickShortcut)
      registerQuickShortcut(next)
      saveQuickSettings().catch(() => {})
      return { shortcut: quickShortcut, error: quickShortcutError }
    }
    return { shortcut: quickShortcut, error: quickShortcutError }
  })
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
  function localAssets() {
    return assets ??= openAssets(path.join(app.getPath('userData'), 'assets.sqlite'))
  }
  for (const action of ['list', 'detail', 'add', 'update', 'applyTags', 'tagCounts', 'previewTagChange', 'applyTagChange', 'remove', 'asset', 'presetList']) {
    handle('assets:' + action, (...args) => localAssets()[action](...args))
  }
  handle('assets:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: '导出素材迁移包', defaultPath: 'PromptNest-assets-' + new Date().toISOString().slice(0, 10) + '.pnas',
      filters: [{ name: 'PromptNest 素材迁移包', extensions: ['pnas'] }],
    })
    if (canceled) return null
    if (path.extname(filePath).toLowerCase() !== '.pnas') throw new Error('请选择 .pnas 扩展名。')
    const bytes = localAssets().exportPack(localModels().exportPresets())
    await saveFile(filePath, bytes)
    return { path: filePath, bytes: bytes.length }
  })
  handle('assets:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: '导入素材迁移包', properties: ['openFile'], filters: [{ name: 'PromptNest 素材迁移包', extensions: ['pnas'] }],
    })
    if (canceled) return null
    const { readFile } = await import('node:fs/promises')
    const bytes = await readFile(filePaths[0])
    if (bytes.length > 520 * 1024 * 1024) throw new Error('素材迁移包超过 512 MB。')
    const result = localAssets().importPack(bytes, localModels())
    return result
  })
  handle('assets:export-file', async (id, variant) => {
    const item = localAssets().asset(id, variant)
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: variant === 'thumb' ? '导出素材缩略图' : '导出素材原文件', defaultPath: item.name,
      filters: [{ name: item.mime, extensions: [item.ext] }],
    })
    if (canceled) return false
    if (path.extname(filePath).toLowerCase() !== '.' + item.ext) throw new Error('请选择正确的文件扩展名。')
    return saveFile(filePath, item.bytes)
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
  installQuickTray()
  await refreshQuickCall().catch(() => {})
  await loadQuickSettings().catch(() => {})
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
    globalShortcut.unregisterAll()
    tray?.destroy()
    assets?.close()
    models?.close()
    sync?.close()
    store?.close()
  })
  app.whenReady().then(launch).catch(error => {
    dialog.showErrorBox('PromptNest 启动失败', error.message)
    app.quit()
  })
}
