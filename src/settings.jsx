import React, { useState } from 'react'
import { Folder, HardDrive, FolderSync, Cloud, RefreshCw, Upload, Download, FileJson, FileText, Table2, Check, Globe } from 'lucide-react'
import Papa from 'papaparse'
import { blankContent, getType, promptOutput, savePrompt, MAX_BACKUP_BYTES } from './domain.mjs'
import { parseBackup } from './workspace.mjs'
import { api, errorText } from './bridge.mjs'
import { Modal, FormFooter, SyncLabel, Notice, formatDate } from './ui.jsx'

export function SyncSettings({ status, desktop, onClose, notify }) {
  const [mode, setMode] = useState(status.mode)
  const [folder, setFolder] = useState(status.folder ?? '')
  const [url, setUrl] = useState(status.mode === 'server' ? status.url : '')
  const [secret, setSecret] = useState('')
  const [dav, setDav] = useState({ url: status.mode === 'webdav' ? status.url + '/' : '', username: status.username ?? '', password: '' })
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  const [unavailable, setUnavailable] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const locked = saving || testing
  const reuse = status.mode === 'webdav' && dav.url.trim().replace(/\/+$/, '') === status.url && dav.username.trim() === status.username
  const unsavedDav = mode === 'webdav' && (!reuse || Boolean(dav.password))
  function updateDav(key, value) {
    setDav({ ...dav, [key]: value })
    setUnavailable('')
    setTested(false)
    setError('')
  }
  async function testConnection() {
    setTesting(true)
    setUnavailable('')
    setTested(false)
    setError('')
    try {
      const result = await api.testWebdav(dav)
      if (result?.unavailable) return setUnavailable(result.message)
      setTested(true)
    } catch (cause) { setError(errorText(cause)) }
    finally { setTesting(false) }
  }
  async function choose() {
    try {
      const selection = await api.chooseFolder()
      if (selection) setFolder(selection)
    } catch (cause) { setError(errorText(cause)) }
  }
  async function save(offline = false) {
    if (locked) return
    setSaving(true)
    setTested(false)
    setUnavailable('')
    setError('')
    try {
      const result = await api.configure(mode === 'webdav' ? { mode, ...dav, offline } : { mode, folder, url, secret })
      if (result?.unavailable) {
        setSaving(false)
        return setUnavailable(result.message)
      }
      notify(offline ? '连接已保存在本机，验证通过后自动同步' : mode === 'local' ? '已切换为仅本机保存' : '已保存连接设置，正在尝试同步')
      onClose()
    } catch (cause) { setError(errorText(cause)); setSaving(false) }
  }
  const modes = [['local', '仅本机', HardDrive], ['folder', '共享目录', FolderSync], ['webdav', 'WebDAV', Globe], ['server', '自托管服务', Cloud]]
  return <Modal title="同步设置" onClose={() => { if (!saving) onClose() }} footer={desktop && <div className="sync-actions">
    {unavailable && <div className="offline-option">
      <Notice error={unavailable}/>
      <p className="hint">离线保存将替换当前连接。应用会自动验证目录，通过后合并本机与远端资料。</p>
    </div>}
    <FormFooter onClose={onClose} onSave={() => save()} busy={locked || status.busy} error={error}
      label={saving ? '正在保存' : unavailable ? '重试连接' : '保存设置'}
      extra={unavailable && <button className="btn" disabled={locked || status.busy} onClick={() => save(true)}>离线保存</button>}/>
  </div>}>
    <div className="group-head"><strong className="inline"><SyncLabel status={status}/></strong>
      {status.mode !== 'local' && status.mode === mode && !unsavedDav && <button className="btn small" disabled={status.busy || locked} onClick={() => { setTested(false); setUnavailable(''); setError(''); api.sync().catch(cause => setError(errorText(cause))) }}>
        <RefreshCw size={14}/>立即同步</button>}</div>
    {status.mode !== 'local' && <p className="hint">最近成功时间　{status.lastSyncAt ? formatDate(status.lastSyncAt, true) : '尚未完成'}　待同步 {status.pending} 条</p>}
    {mode === status.mode && !unsavedDav && !unavailable && <>
      <Notice error={status.error}/>
      {status.unverified && <p className="note">{status.paused ? '自动验证已暂停。请核对连接设置，再点「立即同步」。' :
        '修改已保存在本机。应用会在一分钟内重新验证目录，验证通过后自动同步。'}</p>}
    </>}
    {desktop ? <>
      <div className="modes">{modes.map(([key, label, Icon]) => <button className={mode === key ? 'active' : ''} key={key}
        disabled={locked} aria-pressed={mode === key} onClick={() => { setMode(key); setUnavailable(''); setError(''); setTested(false) }}><Icon size={19}/>{label}</button>)}</div>
      {mode === 'local' && <p className="note">提示词和版本保存在此电脑。可在「导入与导出」中保存完整 JSON 备份。</p>}
      {mode === 'folder' && <>
        <p className="hint">在两台电脑上选择同一个网盘同步目录或共享文件夹。应用会在其中创建 PromptNest.library，并以明文 JSON 存储修改记录。请使用仅自己可访问的目录。「目录已同步」表示本机完成了读写，跨电脑传输进度以网盘为准。</p>
        <div className="folder-pick"><span>{folder || '未选择同步目录'}</span><button className="btn" onClick={choose}><Folder size={15}/>选择目录</button></div>
      </>}
      {mode === 'webdav' && <div className="dav-settings">
        <label className="field">WebDAV 目录地址<input type="url" disabled={locked} value={dav.url}
          placeholder="https://dav.example.com/dav/" spellCheck={false} onChange={e => updateDav('url', e.target.value)}/></label>
        <div className="two-col">
          <label className="field">用户名<input value={dav.username} disabled={locked} autoComplete="off"
            placeholder="账号或邮箱" onChange={e => updateDav('username', e.target.value)}/></label>
          <label className="field">应用密码<input type="password" value={dav.password} disabled={locked} autoComplete="off"
            placeholder={reuse ? '留空沿用已保存的密码' : '应用专用密码或密码'} onChange={e => updateDav('password', e.target.value)}/></label>
        </div>
        <div className="buttons">
          <button className="btn small" disabled={locked} onClick={testConnection}><RefreshCw size={14} className={testing ? 'spinning' : ''}/>{testing ? '正在测试' : '测试连接'}</button>
          <span className={tested ? 'dav-success inline' : 'hint'} role="status">{tested ? <><Check size={15}/>目录可读取，上传时验证写入权限</> : '只读测试，不上传资料库'}</span>
        </div>
        <p className="hint">填写已有的私人目录，远程地址使用 HTTPS。保存后会在其中创建 PromptNest.library，提示词和历史以明文 JSON 存放。密码由系统加密保存在本机。</p>
      </div>}
      {mode === 'server' && <>
        <label className="field">服务地址<input value={url} placeholder="https://sync.example.com" onChange={e => setUrl(e.target.value)}/></label>
        <label className="field">同步密钥<input type="password" autoComplete="off" value={secret} placeholder={status.mode === 'server' && status.url === url ? '留空沿用已保存的密钥' : '输入同步服务的访问密钥'} onChange={e => setSecret(e.target.value)}/></label>
        <p className="hint">需先运行随附的 PromptNest 同步服务。本机测试可使用 http://127.0.0.1:39721，远程连接使用 HTTPS。</p>
      </>}
      {mode !== 'local' && <p className="note">双向合并提示词、已入库的镜头设定、自定义类型、版本和回收站。两端同时修改时保留冲突副本。草稿、参考帧、额度和使用记录仅留在本机。</p>}
    </> : <p className="note">浏览器预览将数据保存在当前浏览器中。请在 Windows 桌面版配置 WebDAV、共享目录或自托管服务。</p>}
  </Modal>
}

function fromText(title, content, typeId, extra = {}) {
  if (!content.trim()) throw new Error('正文为空，请检查文件。')
  return savePrompt(null, { ...blankContent(typeId), title: title.trim(), content, ...extra })
}

async function readBackup(file, types) {
  if (file.size > MAX_BACKUP_BYTES) throw new Error('请选择小于 64 MB 的文件。')
  const text = (await file.text()).replace(/^\uFEFF/, '')
  const suffix = file.name.split('.').at(-1).toLowerCase()
  if (suffix === 'json') return parseBackup(text)
  const documents = []
  if (suffix === 'txt' || suffix === 'md') {
    const heading = text.match(/^#\s+(.+)$/m)
    documents.push(fromText(heading?.[1] || file.name.replace(/\.[^.]+$/, ''), text, 'text'))
  } else if (suffix === 'csv') {
    const { data, errors } = Papa.parse(text, { header: true, skipEmptyLines: 'greedy' })
    if (errors.length || !data.length) throw new Error('CSV 格式无效，请使用标题和正文列。')
    for (const row of data) {
      const title = row['标题'] ?? row.title
      const content = row['正文'] ?? row.content
      if (!title || !content) throw new Error('CSV 需要「标题」「正文」两列，且每行均需填写。')
      const type = types.find(t => t.name === row['类型'] || t.id === row.type)
      const tags = (row['标签'] ?? row.tags ?? '').split(/[,，、]/).map(tag => tag.trim()).filter(Boolean)
      documents.push(fromText(title, content, type?.id ?? 'text', {
        tags, model: row['模型'] ?? '', folder: row['文件夹'] ?? '', description: row['简介'] ?? '',
      }))
    }
  } else throw new Error('请选择 JSON、CSV、Markdown 或 TXT 文件。')
  return { documents, usage: {} }
}

export function Transfer({ prompts, types, onClose, notify, imported }) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)
  async function load(event) {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file || busy) return
    setError('')
    setPending(null)
    setBusy(true)
    try { setPending(await readBackup(file, types)) }
    catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  async function accept() {
    if (!pending || busy) return
    setBusy(true)
    try {
      const text = JSON.stringify({ ...pending, version: 1, format: 'promptnest-backup' })
      const result = await api.change({ action: 'import', text })
      imported()
      notify('已导入 ' + result.imported + ' 条记录' + (result.conflicts ? '，含 ' + result.conflicts + ' 条冲突副本' : ''))
    } catch (cause) { setError(errorText(cause)); setBusy(false) }
  }
  async function download(format) {
    setError('')
    setBusy(true)
    try {
      let text
      const body = p => promptOutput(p, getType(types, p.typeId), {}, true)
      if (format === 'md') text = prompts.map(p => '# ' + p.title + '\n\n' + body(p)).join('\n\n---\n\n')
      if (format === 'csv') text = '\uFEFF' + Papa.unparse(prompts.map(p => ({
        标题: p.title, 类型: getType(types, p.typeId).name, 正文: body(p), 标签: p.tags.join('，'), 模型: p.model, 文件夹: p.folder, 简介: p.description,
      })), { escapeFormulae: true })
      if (await api.exportFile(format, text)) notify('已导出 ' + format.toUpperCase() + ' 文件')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  return <Modal title="导入与导出" onClose={onClose}>
    <h3 className="inline"><Upload size={16}/>导入到当前资料库</h3>
    <p className="hint">JSON 备份会合并记录，跳过完全相同的内容并保留冲突副本。CSV 首行需含「标题」「正文」。每个 Markdown 或 TXT 文件作为一条提示词导入。</p>
    <label className="btn dashed"><Upload size={16}/>选择文件<input className="visually-hidden" type="file" accept=".json,.txt,.md,.csv" disabled={busy} onChange={load}/></label>
    {pending && <div className="group-head"><span>文件中共 {pending.documents.length} 条记录</span><button className="btn primary" disabled={busy || !pending.documents.length} onClick={accept}><Check size={16}/>确认合并</button></div>}
    <hr/>
    <h3 className="inline"><Download size={16}/>导出资料库</h3>
    <button className="btn export" disabled={busy} onClick={() => download('json')}><FileJson size={18}/>导出完整 JSON 备份</button>
    <p className="hint">JSON 包含已入库的镜头设定、自定义类型、历史版本、回收站和使用记录，不含本机草稿、参考帧和额度。CSV 和 Markdown 仅导出在用提示词的成品文字与参数。</p>
    <div className="buttons"><button className="btn" disabled={busy || !prompts.length} onClick={() => download('csv')}><Table2 size={15}/>导出 CSV</button>
      <button className="btn" disabled={busy || !prompts.length} onClick={() => download('md')}><FileText size={15}/>导出 Markdown</button></div>
    <Notice error={error}/>
  </Modal>
}
