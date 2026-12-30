import React, { useEffect, useState } from 'react'
import { Image, Film, MessageSquareText, LockKeyhole, ListRestart, Check, Trash2, Plus } from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { Modal, Notice } from './ui.jsx'
import * as agnesDefinitions from './agnes.mjs'
import { kinds, providers, defaults, endpoint, localService, textProtocolInfo } from './providers.mjs'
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
  chat: '用于 OpenAI 兼容服务，支持系统提示词、多轮文字和图片理解。是否能看图取决于所选模型。',
  responses: '以多轮文字和图片提交，关闭服务端响应存储选项。是否能看图取决于所选模型。',
  anthropic: '使用 Anthropic 原生 Messages 协议，支持系统提示词、多轮文字和图片理解。',
  gemini: '使用 Gemini 原生 generateContent 协议，支持系统提示词、多轮文字和图片理解。',
  images: '文生图使用 /images/generations，勾选参考图后使用 /images/edits。支持 Base64 和 HTTPS 结果链接。',
  agnes: '支持文生视频、独立首尾帧、图片与音频参考。固定 720P，4–12 秒。',
  agnesImage: '选择图片模型后，可在图片页核对发送内容。可用模型、额度和费用以当前站点为准。',
  videos: '使用 multipart 提交，可传一张首帧。按任务编号查询状态，再下载成片。请按模型填写允许的秒数和尺寸。',
  ark: '基础地址包含 /api/v3。支持文生视频，也可把首帧和尾帧按角色传给支持的模型。',
  json: '以 JSON 提交 model、prompt，可选 duration、ratio、image、last_frame。查询时在提交路径后追加 /任务编号。需要匹配此格式的服务。',
}
const { flash, agnesSites = { com: { name: '国际站', base: flash.base } }, agnesImageModels = [], agnesVideoModels = [flash.model] } = agnesDefinitions
const isAgnes = protocol => protocol === 'agnes' || protocol === 'agnesImage'

function siteFields(site, saved) {
  return { site, base: agnesSites[site].base, key: '', credentialLabel: '', anonymous: false,
    credentialIds: saved?.site === site ? (saved.credentialIds || (saved.credentialId ? [saved.credentialId] : [])) : [] }
}

function initial(kind, config, protocol = config?.protocol || defaults[kind]) {
  if (isAgnes(protocol)) {
    const site = config?.site || 'com'
    const model = config?.protocol === protocol ? config.model : kind === 'video' ? flash.model : agnesImageModels[0]
    return { kind, protocol, ...siteFields(site, config), model }
  }
  return { kind, base: config?.base || textProtocolInfo?.[protocol]?.base || '', protocol, model: config?.model || '', anonymous: !!config && !config.hasKey,
    path: config?.path || '/videos', key: '', presetId: config?.presetId || '' }
}

function isLocalBase(base) {
  try { return localService(base) } catch { return false }
}

function presetDraft(kind, preset) {
  const draft = initial(kind, { ...preset, presetId: preset.id || '' }, preset.protocol)
  return { ...draft, anonymous: false, key: '', presetId: preset.id || '' }
}

export function ModelSettings({ configs, initialKind, onChange, close, imported }) {
  const [kind, setKind] = useState(initialKind)
  const [forms, setForms] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState(null)
  const [confirm, setConfirm] = useState('')
  const [deleteId, setDeleteId] = useState('')
  const [credentials, setCredentials] = useState(null)
  const [vaultError, setVaultError] = useState('')
  const [added, setAdded] = useState('')
  const [presets, setPresets] = useState(null)
  const [presetNames, setPresetNames] = useState({})
  const [presetSelections, setPresetSelections] = useState({})
  const [presetError, setPresetError] = useState('')
  const [adopted, setAdopted] = useState('')
  const saved = configs[kind]
  const importDraft = imported && imported.kind === kind && adopted === imported.id ? presetDraft(kind, imported) : null
  const form = forms[kind] || importDraft || initial(kind, saved)
  const agnes = isAgnes(form.protocol)
  const available = credentials?.filter(item => item.site === form.site) || []
  const selectedIds = Array.isArray(form.credentialIds) ? form.credentialIds : form.credentialId ? [form.credentialId] : []
  const deleteTarget = available.find(item => item.id === deleteId)
  const selectedItems = available.filter(item => selectedIds.includes(item.id))
  const kindPresets = presets?.filter(item => item.kind === kind) || []
  const selectedPresetId = presetSelections[kind] ?? saved?.presetId ?? ''
  const presetTarget = kindPresets.find(item => item.id === selectedPresetId)
  const presetNeedsKey = Boolean(presetTarget && !presetTarget.hasKey && !isLocalBase(presetTarget.base))
  const newPresetName = presetNames[kind] || ''
  const usersOf = id => [...new Set([
    ...Object.values(configs).filter(c => (c.credentialIds || [c.credentialId]).includes(id)).map(c => kinds[c.kind] + '当前接口'),
    ...(presets || []).filter(c => (c.credentialIds || []).includes(id)).map(c => '配置「' + c.name + '」'),
  ])]
  const inUse = selectedItems.flatMap(item => usersOf(item.id))
  useEffect(() => {
    let live = true
    api.ai.credentials().then(list => { if (live) setCredentials(list) })
      .catch(cause => { if (live) setVaultError(errorText(cause)) })
    api.ai.presets().then(list => { if (live) setPresets(list) })
      .catch(cause => { if (live) setPresetError(errorText(cause)) })
    if (imported?.id) {
      setAdopted(imported.id)
      setPresetSelections(prev => ({ ...prev, [imported.kind]: imported.id }))
      setPresetNames(prev => ({ ...prev, [imported.kind]: imported.name || '' }))
    }
    return () => { live = false }
  }, [])
  function switchProtocol(protocol) {
    if (protocol === form.protocol) return
    reset()
    let next
    if (saved?.protocol === protocol || isAgnes(protocol)) next = initial(kind, saved, protocol)
    else if (agnes || ['anthropic', 'gemini'].includes(protocol) || ['anthropic', 'gemini'].includes(form.protocol)) next = initial(kind, null, protocol)
    else next = { ...form, protocol, key: '' }
    setForms(prev => ({ ...prev, [kind]: next }))
  }
  let local = false
  try { local = localService(form.base) } catch { /* Address is still being typed. */ }
  const canReuse = !adopted && saved?.hasKey && form.base.trim().replace(/\/+$/, '') === saved.base
  function reset() { setModels(null); setError(''); setConfirm(''); setDeleteId(''); setAdded('') }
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
        update({ key: '', credentialLabel: '', credentialIds: [...new Set([...selectedIds, item.id])] })
        setAdded(item.label)
      }
      else if (action === 'delete') {
        if (!deleteTarget) throw new Error('找不到待删除的凭证。')
        const next = await api.ai.removeCredential(deleteTarget.id)
        setCredentials(next)
        setForms(prev => Object.fromEntries(Object.entries(prev).map(([name, draft]) => {
          const currentIds = draft && (draft.credentialIds || [draft.credentialId]).filter(Boolean)
          if (!draft || !currentIds.includes(deleteTarget.id)) return [name, draft]
          const ids = currentIds.filter(id => id !== deleteTarget.id)
          return [name, { ...draft, credentialIds: ids, credentialId: ids[0] || '' }]
        })))
        reset()
      } else {
        if (['save', 'savePreset'].includes(action) && agnes) {
          if (selectedIds.some(id => !available.some(item => item.id === id))) throw new Error('当前轮换池中有不可用凭证，请重新选择。')
          if (!selectedIds.length && !form.key.trim()) throw new Error('请至少选择一个轮换凭证，或填写新的 API 密钥。')
        }
        if (['usePreset', 'deletePreset'].includes(action) && !presetTarget) throw new Error('请先选择已保存的模型配置。')
        if (action === 'usePreset' && presetNeedsKey) {
          setForms(prev => ({ ...prev, [kind]: presetDraft(kind, presetTarget) }))
          setAdopted(presetTarget.id)
          setPresetSelections(prev => ({ ...prev, [kind]: presetTarget.id }))
          setPresetNames(prev => ({ ...prev, [kind]: presetTarget.name }))
          reset()
          throw new Error('请填写本机 API 密钥并保存，再启用这套模型配置。')
        }
        const next = action === 'clear' ? await api.ai.clear(kind)
          : action === 'savePreset' ? await api.ai.savePreset({ ...form, presetId: adopted || undefined, presetName: newPresetName })
            : action === 'usePreset' ? await api.ai.usePreset(presetTarget.id)
              : action === 'deletePreset' ? await api.ai.removePreset(presetTarget.id)
                : await api.ai.save(form)
        // Every mutation returns the complete current config map. Send it to
        // the parent so the composer uses the new interface immediately and
        // cannot keep showing the previous preset after the dialog closes.
        const current = action === 'deletePreset' ? await api.ai.profiles() : next
        const item = current[kind]
        if (item?.credentialId) {
          setCredentials(prev => !prev || prev.some(c => c.id === item.credentialId) ? prev :
            [...prev, { id: item.credentialId, site: item.site, label: item.credentialLabel }])
        }
        onChange(current)
        setPresetSelections(prev => ({ ...prev, [kind]: item?.presetId || '' }))
        if (action === 'savePreset') setPresetNames(prev => ({ ...prev, [kind]: '' }))
        setForms(prev => ({ ...prev, [kind]: null }))
        setAdopted('')
        reset()
        try { setPresets(await api.ai.presets()); setPresetError('') }
        catch (cause) { setPresetError(errorText(cause)) }
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  const unsaved = Object.values(forms).some(Boolean)
  const exit = () => { if (!busy) unsaved ? setConfirm('discard') : close() }
  const cancelConfirm = () => { if (!busy) { setConfirm(''); setError('') } }
  const clear = confirm === 'clear'
  const deleting = confirm === 'delete'
  const deletingPreset = confirm === 'deletePreset'
  const switchingPreset = confirm === 'switchPreset'
  const keyInput = <label className="field">API 密钥<input type="password" aria-label="API 密钥" autoComplete="new-password" spellCheck={false}
    disabled={busy || form.anonymous} value={form.key} placeholder={!agnes && canReuse ? '已加密保存，留空沿用' : '仅填写密钥'}
    onChange={e => update({ key: e.target.value })}/></label>
  return <Modal wide title="模型接口" onClose={exit} footer={<>
    {saved && <button className="link warn" disabled={busy} onClick={() => { setError(''); setConfirm('clear') }}><Trash2 size={15}/>清除当前接口</button>}
    <div className="buttons"><button className="btn" disabled={busy} onClick={exit}>完成</button>
      <button className="btn primary" disabled={busy || (agnes && !credentials)} onClick={() => invoke(adopted ? 'savePreset' : 'save')}><Check size={16}/>{adopted ? '保存密钥并启用' : '保存' + kinds[kind] + '接口'}</button></div>
  </>}>
    <KindTabs kind={kind} configs={configs} disabled={busy} choose={next => { reset(); setKind(next) }}/>
    <div className="ai-settings" key={kind}>
      <div className="model-presets">
        <div className="credential-row">
          <label className="field">已保存的模型配置<select aria-label="已保存的模型配置" value={selectedPresetId} disabled={busy || !presets}
            onChange={e => { setPresetSelections(prev => ({ ...prev, [kind]: e.target.value })); reset() }}>
            <option value="">{kindPresets.length ? '选择一套模型配置' : '还没有命名配置'}</option>
            {kindPresets.map(item => <option value={item.id} key={item.id}>{item.name} · {item.model}</option>)}
          </select></label>
          <div className="model-preset-actions">
            <button type="button" className="btn" disabled={busy || !presetTarget}
              onClick={() => forms[kind] ? setConfirm('switchPreset') : invoke('usePreset')}>{presetNeedsKey ? '填写密钥' : '使用所选配置'}</button>
            <button type="button" className="btn" disabled={busy || !presetTarget} onClick={() => { setError(''); setConfirm('deletePreset') }}>删除所选配置</button>
          </div>
        </div>
        <div className="credential-row">
          <label className="field">模型配置名称<input aria-label="模型配置名称" maxLength={48} autoComplete="off"
            value={newPresetName} disabled={busy} placeholder="例如：日常写作、图片理解、产品生图"
            onChange={e => { setPresetNames(prev => ({ ...prev, [kind]: e.target.value })); setError('') }}/></label>
          <button type="button" className="btn" disabled={busy || !presets || !newPresetName.trim() || agnes && !credentials}
            onClick={() => invoke('savePreset')}><Plus size={15}/>保存为新配置</button>
        </div>
        {adopted && <p className="ai-warning">已载入导入的模型配置「{newPresetName}」。请填写本机 API 密钥并保存；密钥不会从迁移包导入。</p>}
        <p className="hint">{saved?.presetName && !adopted ? '当前使用「' + saved.presetName + '」。底部保存按钮会更新这套配置。' : '可将下方的地址、模型和密钥保存为独立配置。'}
          每种类型可保存多套配置，切换后用于后续生成，已有作品仍保留。</p>
        <Notice error={presetError}/>
      </div>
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
          placeholder={form.protocol === 'ark' ? 'https://ark.cn-beijing.volces.com/api/v3' : textProtocolInfo?.[form.protocol]?.base || 'https://example.com/v1'}
          onChange={e => update({ base: e.target.value, key: '', anonymous: false })}/></label>
        {agnes && <label className="field">模型 ID{kind === 'image'
          ? <select aria-label="模型 ID" value={form.model} disabled={busy} onChange={e => update({ model: e.target.value })}>
            {agnesImageModels.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
          : <select aria-label="模型 ID" value={form.model} disabled={busy || agnesVideoModels.length === 1} onChange={e => update({ model: e.target.value })}>
            {agnesVideoModels.map(id => <option key={id} value={id}>{id} · 免费</option>)}
          </select>}</label>}
      </div>
      {form.protocol === 'json' && <label className="field">提交路径<input aria-label="提交路径" value={form.path}
        placeholder="/videos" disabled={busy} onChange={e => update({ path: e.target.value })}/></label>}
      <div className="ai-protocol"><code>POST {form.base.trim().replace(/\/+$/, '') || '…'}{endpoint(form)}</code>
        {form.protocol === 'agnes' && <code>GET /agnesapi?video_id=…&amp;model_name={form.model}</code>}
        <div>{hints[form.protocol]}</div></div>
      {kind === 'text' && <p className="hint model-vision-hint">支持文字生成、持续对话、识别图片文字和分析画面。请为图片理解选择服务商明确支持视觉输入的模型；普通文字模型仍可用于写作与改写。</p>}
      {agnes ? <div className="credential-panel">
        <p className="hint">{agnesSites[form.site].name}凭证与{form.site === 'cn' ? '国际站' : '国内站'}完全独立。可勾选多个 key，提交新任务时按顺序轮换使用。</p>
        <div className="credential-list" role="group" aria-label="轮换凭证池">
          <strong>{agnesSites[form.site].name}轮换凭证池 · 已存 {available.length} 个，已选 {selectedItems.length} 个</strong>
          {available.map(item => <div className="credential-option" key={item.id}>
            <label><input type="checkbox" checked={selectedIds.includes(item.id)} disabled={busy}
              onChange={e => update({ credentialIds: e.target.checked
                ? [...new Set([...selectedIds, item.id])]
                : selectedIds.filter(id => id !== item.id) })}/>
              <span>{item.label}</span>
            </label>
            <button type="button" className="credential-delete" aria-label={'删除凭证 ' + item.label}
              disabled={busy || !presets || usersOf(item.id).length > 0} title={usersOf(item.id).length ? '先从当前接口与已保存模型配置的轮换池中移除' : '删除本机凭证'}
              onClick={() => { setDeleteId(item.id); setError(''); setConfirm('delete') }}><Trash2 size={14}/></button>
          </div>)}
          {!available.length && <p className="hint">还没有此站点的凭证，请在下方添加第一个 key。</p>}
        </div>
        <div className="credential-row">
          <label className="field">凭证名称（可选）<input aria-label="凭证名称" autoComplete="off" maxLength={48}
            placeholder="留空自动命名，请勿填写密钥" value={form.credentialLabel} disabled={busy}
            onChange={e => update({ credentialLabel: e.target.value })}/></label>
          {keyInput}
          <button className="btn" disabled={busy || !credentials || !form.key.trim()} onClick={() => invoke('add')}>
            <Plus size={15}/>添加到轮换池</button>
        </div>
        {added && <div className="ai-saved" role="status"><Check size={15}/>已添加「{added}」，可继续添加更多 key。</div>}
        <p className="hint">{inUse.length > 0 ? '已选凭证用于' + [...new Set(inUse)].join('、') + '。先从这些接口和模型配置中移除后可删除凭证。' : ''}
          每次新生成按轮换池选择一个 key，同一任务的查询会固定使用该 key。保存接口后生效。</p>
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
      <p className="ai-lock"><LockKeyhole size={15}/>密钥由系统加密保存在本机。{!agnes && '「读取模型」会携带凭据向上方服务查询模型列表。'}保存配置不会联网。</p>
      {saved && !forms[kind] && <div className="ai-saved" role="status"><Check size={15}/>{kinds[kind]}接口已保存 · {saved.model}</div>}
      {!confirm && <Notice error={error}/>}
    </div>
    {confirm && <Modal title={clear ? '清除接口配置' : deleting ? '删除本机凭证' : deletingPreset ? '删除模型配置' : switchingPreset ? '切换模型配置' : '有未保存的设置'} onClose={cancelConfirm}
      footer={<div className="buttons"><button className="btn" disabled={busy} onClick={cancelConfirm}>返回</button>
        <button className="btn danger" disabled={busy} onClick={() => confirm === 'discard' ? close() : invoke(switchingPreset ? 'usePreset' : confirm)}>
          {clear ? '确认清除' : deleting ? '确认删除凭证' : deletingPreset ? '确认删除配置' : switchingPreset ? '确认切换配置' : '放弃更改'}</button></div>}>
      {clear ? <p>清除当前使用的{kinds[kind]}接口。已命名的模型配置、独立凭证和已有生成记录仍保留，可重新选择已保存的配置。</p>
        : deleting ? <p>将从本机永久删除{agnesSites[form.site].name}的「{deleteTarget?.label || '所选凭证'}」及其密钥，删除后无法恢复。</p>
          : deletingPreset ? <p>删除「{presetTarget?.name}」保存的模型配置。当前已经启用的接口和已有作品会保留，后续可重新命名保存。</p>
            : switchingPreset ? <p>切换到「{presetTarget?.name}」并放弃下方尚未保存的修改。已保存的其他模型配置和已有作品会保留。</p>
          : <p>当前有接口设置尚未保存。关闭后会丢弃这些修改，单独添加的凭证仍保留。</p>}
      <Notice error={error}/>
    </Modal>}
  </Modal>
}
