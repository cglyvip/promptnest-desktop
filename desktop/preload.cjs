const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('nest', {
  ai: {
    relayInfo: () => ipcRenderer.invoke('models:relayInfo'),
    profiles: () => ipcRenderer.invoke('models:configList'),
    presets: () => ipcRenderer.invoke('models:presets'),
    savePreset: input => ipcRenderer.invoke('models:savePreset', input),
    usePreset: id => ipcRenderer.invoke('models:usePreset', id),
    removePreset: id => ipcRenderer.invoke('models:removePreset', id),
    credentials: () => ipcRenderer.invoke('models:credentials'),
    addCredential: input => ipcRenderer.invoke('models:addCredential', input),
    removeCredential: id => ipcRenderer.invoke('models:removeCredential', id),
    save: input => ipcRenderer.invoke('models:save', input),
    clear: kind => ipcRenderer.invoke('models:clear', kind),
    models: input => ipcRenderer.invoke('models:models', input),
    submit: input => ipcRenderer.invoke('models:submit', input),
    history: offset => ipcRenderer.invoke('models:history', offset),
    detail: id => ipcRenderer.invoke('models:detail', id),
    asset: id => ipcRenderer.invoke('models:asset', id),
    export: id => ipcRenderer.invoke('models:export', id),
    stop: id => ipcRenderer.invoke('models:stop', id),
    resume: (id, revision) => ipcRenderer.invoke('models:resume', id, revision),
    remove: id => ipcRenderer.invoke('models:remove', id),
    subscribe(callback) {
      const listener = (_event, id, error) => callback(id, error)
      ipcRenderer.on('models:changed', listener)
      return () => ipcRenderer.removeListener('models:changed', listener)
    },
  },
  read: () => ipcRenderer.invoke('library:read'),
  change: command => ipcRenderer.invoke('library:change', command),
  copy: value => ipcRenderer.invoke('library:copy', value),
  saveFrame: (bytes, name) => ipcRenderer.invoke('frame:save', bytes, name),
  exportFile: (format, value) => ipcRenderer.invoke('library:export', format, value),
  chooseFolder: () => ipcRenderer.invoke('sync:choose-folder'),
  configure: settings => ipcRenderer.invoke('sync:configure', settings),
  sync: () => ipcRenderer.invoke('sync:run'),
  testWebdav: settings => ipcRenderer.invoke('sync:test-webdav', settings),
  subscribe(callback) {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('library:snapshot', listener)
    return () => ipcRenderer.removeListener('library:snapshot', listener)
  },
  assets: {
    list: query => ipcRenderer.invoke('assets:list', query),
    detail: id => ipcRenderer.invoke('assets:detail', id),
    add: input => ipcRenderer.invoke('assets:add', input),
    update: (id, patch) => ipcRenderer.invoke('assets:update', id, patch),
    applyTags: (ids, change) => ipcRenderer.invoke('assets:applyTags', ids, change),
    tagCounts: () => ipcRenderer.invoke('assets:tagCounts'),
    previewTagChange: change => ipcRenderer.invoke('assets:previewTagChange', change),
    applyTagChange: (change, revision) => ipcRenderer.invoke('assets:applyTagChange', change, revision),
    remove: id => ipcRenderer.invoke('assets:remove', id),
    file: (id, variant) => ipcRenderer.invoke('assets:asset', id, variant),
    exportFile: (id, variant) => ipcRenderer.invoke('assets:export-file', id, variant),
    exportPack: () => ipcRenderer.invoke('assets:export'),
    importPack: () => ipcRenderer.invoke('assets:import'),
    presets: () => ipcRenderer.invoke('assets:presetList'),
  },
  quick: {
    list: () => ipcRenderer.invoke('quick:list'),
    copy: id => ipcRenderer.invoke('quick:copy', id),
    settings: settings => ipcRenderer.invoke('quick:settings', settings),
    onFocus(callback) {
      const listener = () => callback()
      ipcRenderer.on('quick:focus', listener)
      return () => ipcRenderer.removeListener('quick:focus', listener)
    },
    onCopied(callback) {
      const listener = (_event, message) => callback(message)
      ipcRenderer.on('quick:copied', listener)
      return () => ipcRenderer.removeListener('quick:copied', listener)
    },
  },
})
