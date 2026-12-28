import React, { useEffect, useState } from 'react'
import { Image, Film, MessageSquareText, LockKeyhole, ListRestart, Check, Trash2, Plus } from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { Modal, Notice } from './ui.jsx'
import * as agnesDefinitions from './agnes.mjs'
import { kinds, providers, defaults, endpoint, localService } from './providers.mjs'
import './credential-settings.css'

export const icons = { text: MessageSquareText, image: Image, video: Film }
export function KindTabs({ kind, choose, configs, disabled }) {
  return <div className="ai-tabs">{Object.entries(kinds).map(([key, label]) => {
    const Icon = icons[key]
    return <button key={key} aria-label={label} aria-pressed={kind === key} disabled={disabled} onClick={() => choose(key)}>
      <Icon size={17}/>{label}{configs[key] && <span className="ai-dot" title="已配置"/>}
    </button>
  })}</div>
}

const hints = {
  chat: '保留对话中的系统、用户和助手角色，读取 choices 中的回复。',
  responses: '以消息列表提交，关闭服务端响应存储选项，读取输出文本。',
  images: '文生图使用 /images/generations，勾选参考图后使用 /images/edits。支持 Base64 和 HTTPS 结果链接。',
  agnes: '支持文生视频、独立首尾帧、图片与音频参考。固定 720P，4–12 秒。',
  agnesImage: '选择图片模型后，可在图片页核对发送内容。可用模型、额度和费用以当前站点为准。',
  videos: '使用 multipart 提交，可传一张首帧。按任务编号查询状态，再下载成片。请按模型填写允许的秒数和尺寸。',
  ark: '基础地址包含 /api/v3。支持文生视频，也可把首帧和尾帧按角色传给支持的模型。',
  json: '以 JSON 提交 model、prompt，可选 duration、ratio、image、last_frame。查询时在提交路径后追加 /任务编号。需要匹配此格式的服务。',
}
const { flash, agnesSites = { com: { name: '国际站', base: flash.base } }, agnesImageModels = [] } = agnesDefinitions
const isAgnes = protocol => protocol === 'agnes' || protocol === 'agnesImage'

function siteFields(site, saved) {
  return { site, base: agnesSites[site].base, key: '', credentialLabel: '', anonymous: false,
    credentialId: saved?.site === site ? saved.credentialId : '' }
}

function initial(kind, config, protocol = config?.protocol || defaults[kind]) {
  if (isAgnes(protocol)) {
    const site = config?.site || 'com'
    const model = config?.protocol === protocol ? config.model : kind === 'video' ? flash.model : agnesImageModels[0]
    return { kind, protocol, ...siteFields(site, config), model }
  }
  return { kind, base: config?.base || '', protocol, model: config?.model || '', anonymous: !!config && !config.hasKey,
    path: config?.path || '/videos', key: '' }
}

export function ModelSettings({ configs, initialKind, onChange, close }) {
  const [kind, setKind] = useState(initialKind)
  const [forms, setForms] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState(null)
  const [confirm, setConfirm] = useState('')
  const [credentials, setCredentials] = useState(null)
  const [vaultError, setVaultError] = useState('')
  const [added, setAdded] = useState('')
  const saved = configs[kind]
  const form = forms[kind] || initial(kind, saved)
  const agnes = isAgnes(form.protocol)
  const available = credentials?.filter(item => item.site === form.site) || []
  const selected = available.find(item => item.id === form.credentialId)
  const inUse = selected && Object.values(configs).filter(c => c.credentialId === selected.id).map(c => kinds[c.kind])
  useEffect(() => {
    let live = true
    api.ai.credentials().then(list => { if (live) setCredentials(list) })
      .catch(cause => { if (live) setVaultError(errorText(cause)) })
    return () => { live = false }
  }, [])
  function switchProtocol(protocol) {
    if (protocol === form.protocol) return
    reset()
    let next
    if (saved?.protocol === protocol || isAgnes(protocol)) next = initial(kind, saved, protocol)
    else if (agnes) next = initial(kind, null, protocol)
    else next = { ...form, protocol, key: '' }
    setForms(prev => ({ ...prev, [kind]: next }))
  }
  let local = false
  try { local = localService(form.base) } catch { /* Address is still being typed. */ }
  const canReuse = saved?.hasKey && form.base.trim().replace(/\/+$/, '') === saved.base
  function reset() { setModels(null); setError(''); setConfirm(''); setAdded('') }
  function update(patch) {
    if (patch.model === undefined) reset()
    else setError('')
    setForms(prev => ({ ...prev, [kind]: { ...form, ...patch } }))
  }
  async function invoke(action) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (action === 'list') setModels(await api.ai.models(form))
      else if (action === 'add') {
        const item = await api.ai.addCredential({ site: form.site, label: form.credentialLabel, key: form.key })
        setCredentials(prev => [...prev, item])
        update({ key: '', credentialLabel: '' })
        setAdded(item.label)
      }
      else if (action === 'delete') {
        const next = await api.ai.removeCredential(selected.id)
        setCredentials(next)
        setForms(prev => Object.fromEntries(Object.entries(prev).map(([name, draft]) =>
          [name, draft?.credentialId === selected.id ? { ...draft, credentialId: '' } : draft])))
        reset()
      } else {
        if (action === 'save' && agnes) {
          if (form.credentialId && !selected) throw new Error('当前凭证不可用，请重新选择。')
          if (!form.credentialId && !form.key.trim()) throw new Error('请选用本站已有凭证，或填写新凭证的 API 密钥。')
        }
        const next = action === 'clear' ? await api.ai.clear(kind) : await api.ai.save(form)
        const item = next[kind]
        if (item?.credentialId) {
          setCredentials(prev => !prev || prev.some(c => c.id === item.credentialId) ? prev :
            [...prev, { id: item.credentialId, site: item.site, label: item.credentialLabel }])
        }
        onChange(next)
        setForms(prev => ({ ...prev, [kind]: null }))
        reset()
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  const unsaved = Object.values(forms).some(Boolean)
  const exit = () => { if (!busy) unsaved ? setConfirm('discard') : close() }
  const cancelConfirm = () => { if (!busy) { setConfirm(''); setError('') } }
  const clear = confirm === 'clear'
  const deleting = confirm === 'delete'
  const keyInput = <label className="field">API 密钥<input type="password" aria-label="API 密钥" autoComplete="new-password" spellCheck={false}
    disabled={busy || form.anonymous} value={form.key} placeholder={!agnes && canReuse ? '已加密保存，留空沿用' : '仅填写密钥'}
    onChange={e => update({ key: e.target.value })}/></label>
  return <Modal wide title="模型接口" onClose={exit} footer={<>
    {saved && <button className="link warn" disabled={busy} onClick={() => { setError(''); setConfirm('clear') }}><Trash2 size={15}/>清除当前接口</button>}
    <div className="buttons"><button className="btn" disabled={busy} onClick={exit}>完成</button>
      <button className="btn primary" disabled={busy || (agnes && !credentials)} onClick={() => invoke('save')}><Check size={16}/>保存{kinds[kind]}接口</button></div>
  </>}>
    <KindTabs kind={kind} configs={configs} disabled={busy} choose={next => { reset(); setKind(next) }}/>
    <div className="ai-settings" key={kind}>
      <div className="credential-row">
        <label className="field">接口协议<select aria-label="接口协议" value={form.protocol} disabled={busy}
          onChange={e => switchProtocol(e.target.value)}>
          {Object.entries(providers).filter(([, p]) => p.kind === kind).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
        </select></label>
        {agnes && <label className="field">Agnes 站点<select aria-label="Agnes 站点" value={form.site} disabled={busy}
          onChange={e => update(siteFields(e.target.value, saved))}>
          {Object.entries(agnesSites).map(([site, item]) => <option key={site} value={site}>{item.name} · .{site}</option>)}
        </select></label>}
      </div>
      <div className="credential-row">
        <label className="field">API 基础地址<input aria-label="API 基础地址" value={form.base} readOnly={agnes} disabled={busy} spellCheck={false}
          placeholder={form.protocol === 'ark' ? 'https://ark.cn-beijing.volces.com/api/v3' : 'https://example.com/v1'}
          onChange={e => update({ base: e.target.value, key: '', anonymous: false })}/></label>
        {agnes && <label className="field">模型 ID{kind === 'image'
          ? <select aria-label="模型 ID" value={form.model} disabled={busy} onChange={e => update({ model: e.target.value })}>
            {agnesImageModels.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
          : <input aria-label="模型 ID" readOnly value={form.model}/>}</label>}
      </div>
      {form.protocol === 'json' && <label className="field">提交路径<input aria-label="提交路径" value={form.path}
        placeholder="/videos" disabled={busy} onChange={e => update({ path: e.target.value })}/></label>}
      <div className="ai-protocol"><code>POST {form.base.trim().replace(/\/+$/, '') || '…'}{endpoint(form)}</code>
        {form.protocol === 'agnes' && <code>GET /agnesapi?video_id=…&amp;model_name={flash.model}</code>}
        <div>{hints[form.protocol]}</div></div>
      {agnes ? <div className="credential-panel">
        {!agnesSites.cn && <p className="hint">当前版本仅提供国际站。请勿在国际站填写国内站密钥。</p>}
        <div className="credential-row">
          <label className="field">当前凭证 · {agnesSites[form.site].name}已存 {available.length} 个
            <select aria-label="当前凭证" disabled={busy || !credentials} value={form.credentialId || ''}
              onChange={e => update({ credentialId: e.target.value, key: '', credentialLabel: '' })}>
              <option value="">＋ 新增凭证</option>
              {available.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {selected ? <>
            <button className="btn" disabled={busy} onClick={() => update({ credentialId: '', key: '', credentialLabel: '' })}>
              <Plus size={15}/>新增凭证</button>
            <button className="btn warn" disabled={busy || inUse.length > 0} onClick={() => { setError(''); setConfirm('delete') }}>
              <Trash2 size={15}/>删除凭证</button>
          </> : <button className="btn" disabled={busy || !credentials || !form.key.trim()} onClick={() => invoke('add')}>
            <Plus size={15}/>添加并继续</button>}
        </div>
        {!form.credentialId && <div className="credential-row">
          <label className="field">凭证名称（可选）<input aria-label="凭证名称" autoComplete="off" maxLength={48}
            placeholder="留空自动命名，请勿填写密钥" value={form.credentialLabel} disabled={busy}
            onChange={e => update({ credentialLabel: e.target.value })}/></label>
          {keyInput}
        </div>}
        {added && <div className="ai-saved" role="status"><Check size={15}/>已添加「{added}」，可继续添加或从上方选择。</div>}
        <p className="hint">{inUse?.length > 0 ? '已用于' + inUse.join('、') + '接口，更换或清除这些接口后可删除。' :
          !selected && '“添加并继续”仅保存凭证。'}同一站点的图片和视频可选用同一凭证。保存接口后生效。</p>
        <Notice error={vaultError}/>
      </div> : keyInput}
      {local && <label className="check"><input type="checkbox" checked={form.anonymous} disabled={busy}
        onChange={e => update({ anonymous: e.target.checked, key: '' })}/>本机服务无需密钥</label>}
      {!agnes && <div className="ai-model-row">
        <label className="field">模型 ID<input aria-label="模型 ID" value={form.model} disabled={busy} spellCheck={false}
          placeholder="按服务商提供的名称填写" list="ai-models" onChange={e => update({ model: e.target.value })}/></label>
        <datalist id="ai-models">{models?.map((id, i) => <option key={i} value={id}/>)}</datalist>
        <button className="btn" disabled={busy || !form.base} onClick={() => invoke('list')}><ListRestart size={16}/>{busy ? '处理中…' : '读取模型'}</button>
      </div>}
      {models && <p className="hint" role="status">读到 {models.length} 个模型。{models.includes(form.model) ? '列表中有当前模型。' : '可在模型 ID 栏选择或手填。'}实际调用权限以服务商为准。</p>}
      <p className="ai-lock"><LockKeyhole size={15}/>密钥由系统加密保存在本机。{!agnes && '「读取模型」会将凭据发往上方地址的 GET /models。'}保存配置不会联网。</p>
      {saved && !forms[kind] && <div className="ai-saved" role="status"><Check size={15}/>{kinds[kind]}接口已保存 · {saved.model}</div>}
      {!confirm && <Notice error={error}/>}
    </div>
    {confirm && <Modal title={clear ? '清除接口配置' : deleting ? '删除本机凭证' : '有未保存的设置'} onClose={cancelConfirm}
      footer={<div className="buttons"><button className="btn" disabled={busy} onClick={cancelConfirm}>返回</button>
        <button className="btn danger" disabled={busy} onClick={() => confirm === 'discard' ? close() : invoke(confirm)}>
          {clear ? '确认清除' : deleting ? '确认删除凭证' : '放弃更改'}</button></div>}>
      {clear ? <p>清除本机的{kinds[kind]}接口{saved.credentialId ? '配置，独立保存的凭证和已有生成记录仍保留。' : '及密钥，已有生成记录仍保留。'}</p>
        : deleting ? <p>将从本机永久删除{agnesSites[form.site].name}的「{selected.label}」及其密钥，删除后无法恢复。</p>
          : <p>当前有接口设置尚未保存。关闭后会丢弃这些修改，单独添加的凭证仍保留。</p>}
      <Notice error={error}/>
    </Modal>}
  </Modal>
}
