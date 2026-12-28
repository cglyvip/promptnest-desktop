import React, { useState } from 'react'
import { Image, Film, MessageSquareText, LockKeyhole, ListRestart, Check, Trash2 } from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { Modal, Notice } from './ui.jsx'
import { kinds, providers, defaults, endpoint, localService } from './providers.mjs'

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
  videos: '使用 multipart 提交，可传一张首帧。按任务编号查询状态，再下载成片。请按模型填写允许的秒数和尺寸。',
  ark: '基础地址包含 /api/v3。支持文生视频，也可把首帧和尾帧按角色传给支持的模型。',
  json: '以 JSON 提交 model、prompt，可选 duration、ratio、image、last_frame。查询时在提交路径后追加 /任务编号。需要匹配此格式的服务。',
}
function initial(kind, config) {
  return { kind, base: config?.base || '', protocol: config?.protocol || defaults[kind], model: config?.model || '',
    anonymous: !!config && !config.hasKey, path: config?.path || '/videos', key: '' }
}
export function ModelSettings({ configs, initialKind, onChange, close }) {
  const [kind, setKind] = useState(initialKind)
  const [forms, setForms] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [models, setModels] = useState(null)
  const [remove, setRemove] = useState(false)
  const saved = configs[kind]
  const form = forms[kind] || initial(kind, saved)
  let local = false
  try { local = localService(form.base) } catch { /* Address is still being typed. */ }
  const canReuse = saved?.hasKey && form.base.trim().replace(/\/+$/, '') === saved.base
  function reset() { setModels(null); setError(''); setRemove(false) }
  function update(patch) {
    if (patch.model === undefined) reset()
    setForms(prev => ({ ...prev, [kind]: { ...form, ...patch } }))
  }
  async function invoke(action) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (action === 'list') setModels(await api.ai.models(form))
      else {
        const next = action === 'clear' ? await api.ai.clear(kind) : await api.ai.save(form)
        onChange(next)
        setForms(prev => ({ ...prev, [kind]: null }))
        reset()
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  const unsaved = Object.values(forms).some(Boolean)
  const [discard, setDiscard] = useState(false)
  const exit = () => { if (!busy) unsaved ? setDiscard(true) : close() }
  return <Modal wide title="模型接口" onClose={exit} footer={<>
    {saved && <button className="link warn" disabled={busy} onClick={() => setRemove(true)}><Trash2 size={15}/>清除当前接口</button>}
    <div className="buttons"><button className="btn" disabled={busy} onClick={exit}>完成</button>
      <button className="btn primary" disabled={busy} onClick={() => invoke('save')}><Check size={16}/>保存{kinds[kind]}接口</button></div>
  </>}>
    <KindTabs kind={kind} configs={configs} disabled={busy} choose={next => { reset(); setKind(next) }}/>
    <div className="ai-settings" key={kind}>
      <label className="field">接口协议<select aria-label="接口协议" value={form.protocol} disabled={busy}
        onChange={e => update({ protocol: e.target.value })}>
        {Object.entries(providers).filter(([, p]) => p.kind === kind).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
      </select></label>
      <label className="field">API 基础地址<input aria-label="API 基础地址" value={form.base} disabled={busy} spellCheck={false}
        placeholder={form.protocol === 'ark' ? 'https://ark.cn-beijing.volces.com/api/v3' : 'https://example.com/v1'}
        onChange={e => update({ base: e.target.value, key: '', anonymous: false })}/></label>
      {form.protocol === 'json' && <label className="field">提交路径<input aria-label="提交路径" value={form.path}
        placeholder="/videos" disabled={busy} onChange={e => update({ path: e.target.value })}/></label>}
      <div className="ai-protocol"><code>POST {form.base.trim().replace(/\/+$/, '') || '…'}{endpoint(form)}</code>
        <div>{hints[form.protocol]}</div></div>
      <label className="field">API 密钥<input type="password" aria-label="API 密钥" autoComplete="new-password" spellCheck={false}
        disabled={busy || form.anonymous} value={form.key} placeholder={canReuse ? '已加密保存，留空沿用' : '仅填密钥，不含 Bearer'}
        onChange={e => update({ key: e.target.value })}/></label>
      {local && <label className="check"><input type="checkbox" checked={form.anonymous} disabled={busy}
        onChange={e => update({ anonymous: e.target.checked, key: '' })}/>本机服务无需密钥</label>}
      <div className="ai-model-row">
        <label className="field">模型 ID<input aria-label="模型 ID" value={form.model} disabled={busy} spellCheck={false}
          placeholder="按服务商提供的名称填写" list="ai-models" onChange={e => update({ model: e.target.value })}/></label>
        <datalist id="ai-models">{models?.map((id, i) => <option key={i} value={id}/>)}</datalist>
        <button className="btn" disabled={busy || !form.base} onClick={() => invoke('list')}><ListRestart size={16}/>{busy ? '处理中…' : '读取模型'}</button>
      </div>
      {models && <p className="hint" role="status">读到 {models.length} 个模型。{models.includes(form.model) ? '列表中有当前模型。' : '可在模型 ID 栏选择或手填。'}实际调用权限以服务商为准。</p>}
      <p className="ai-lock"><LockKeyhole size={15}/>密钥由系统加密保存在本机。「读取模型」会将凭据发往上方地址的 GET /models。保存配置不会联网。</p>
      {saved && !forms[kind] && <div className="ai-saved" role="status"><Check size={15}/>{kinds[kind]}接口已保存 · {saved.model}</div>}
      <Notice error={error}/>
    </div>
    {(remove || discard) && <Modal title={remove ? '清除接口配置' : '有未保存的设置'} onClose={() => { setRemove(false); setDiscard(false) }}
      footer={<div className="buttons"><button className="btn" onClick={() => { setRemove(false); setDiscard(false) }}>返回</button>
        <button className="btn danger" disabled={busy} onClick={() => remove ? invoke('clear') : close()}>{remove ? '确认清除' : '放弃更改'}</button></div>}>
      <p>{remove ? '清除本机的' + kinds[kind] + '接口及密钥，已有生成记录仍保留。' : '当前有接口设置尚未保存。关闭后会丢弃这些修改。'}</p>
      <Notice error={error}/>
    </Modal>}
  </Modal>
}
