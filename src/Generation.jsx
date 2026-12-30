import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRight, Settings2, Sparkles, History, Download, Copy, Play, Pause,
  Plus, ArrowLeft, Trash2, RefreshCw, Save, Film, TriangleAlert, ScanLine, MessageSquare, ScanEye,
} from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { Modal, Notice, formatDate } from './ui.jsx'
import { inspectAssetFile } from './asset-client.mjs'
import { ROLES, blankContent, savePrompt } from './domain.mjs'
import { RATIOS } from './shot-schema.mjs'
import { kinds, mediaTypes, endpoint, providers } from './providers.mjs'
import { Extract, readFrame, imageFrame, useObjectUrl } from './frames.jsx'
import { icons, KindTabs, ModelSettings } from './ModelSettings.jsx'
import { flash } from './agnes.mjs'
import { flashDraft, flashSubmission, FlashFields, FlashBill, RelayConfirm } from './Agnes.jsx'
import { TextEditor, VisionAttachments, visionImage } from './Vision.jsx'
import { EXAMPLE_SCHEMA, parseSchemaText } from './json-schema.mjs'
import './generation.css'

const states = { uploading: '中转中', sending: '提交中', running: '生成中', paused: '已暂停', unknown: '结果待核实', done: '已完成', failed: '未成功' }
const running = job => ['uploading', 'sending', 'running'].includes(job.state)
const labels = { text: '生成文本', image: '生成图片', video: '生成视频' }
const charges = { text: '按输入与输出用量等计费', image: '按图片数量、尺寸或用量等计费', video: '按视频时长、分辨率或用量等计费' }
const asText = request => request.messages?.map(m => '[' + ROLES[m.role] + ']\n' + m.content).join('\n\n') ?? request.prompt
function imageSize(value, protocol) {
  const size = String(value || '').trim()
  if (!protocol) return size
  if (protocol === 'agnesImage') return ['1K', '2K', '3K', '4K'].includes(size.toUpperCase()) ? size.toUpperCase() : ''
  return /^\d{2,5}x\d{2,5}$/i.test(size) ? size.toLowerCase() : ''
}
const params = spec => [flash.modes[spec.mode], spec.imageCount && spec.imageCount + ' 张图',
  spec.audioCount && spec.audioCount + ' 段音频', spec.localCount && spec.localCount + ' 个中转文件',
  spec.attachments?.length && spec.attachments.length + ' 张理解图片',
  spec.temperature != null && '温度 ' + spec.temperature, spec.maxTokens && '最多 ' + spec.maxTokens + ' tokens',
  spec.stream && '逐段显示', spec.schema && '结构化 JSON',
  spec.seed != null && '种子 ' + spec.seed, spec.size, spec.ratio, spec.seconds && spec.seconds + ' 秒', spec.first && '首帧', spec.last && '尾帧'].filter(Boolean).join(' · ')
function init(seed) {
  return {
    title: seed.title, source: seed.source,
    kind: seed.kind || 'text', prompt: seed.prompt || '', messages: seed.messages || null, size: '', seconds: seed.seconds || '',
    ratio: seed.ratio || '',
    attachments: seed.attachments || [], missingAttachments: [], systemPrompt: '', temperature: '', maxTokens: '',
    stream: false, structured: false, schemaText: '',
    useFirst: !!seed.first && seed.kind !== 'text', useLast: !!seed.last && seed.kind === 'video',
  }
}
function FrameChoice({ label, value, enabled, set, update }) {
  const url = useObjectUrl(value)
  return <div className={'ai-ref' + (enabled ? ' checked' : '')}>
    {url && <img src={url} alt={'待发送' + label}/>}
    <div>
      <label className="check"><input type="checkbox" disabled={!value && !enabled} checked={enabled} onChange={e => set(e.target.checked)}/>{'发送' + label}</label>
      <label className="link">{value ? '更换图片' : '添加图片'}<input type="file" hidden aria-label={'添加' + label} accept="image/png,image/jpeg,image/webp"
        onChange={e => { update(e.target.files[0]); e.target.value = '' }}/></label>
    </div>
  </div>
}
async function loadPNG(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 60 * 1024 * 1024) throw new Error('请选择 60 MB 内的 PNG、JPEG 或 WebP 图片。')
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width * bitmap.height > 36e6) throw new Error('图片超过 3600 万像素。')
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d').drawImage(bitmap, 0, 0)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('转换 PNG 失败。')
    return blob
  } finally { bitmap.close() }
}

function Request({ form, set, choose, configs, configure, frames, selectFrame, notices, busy, draft, selectAsset,
  presets, switchPreset, addVision, removeVision, clearMissing, setQuestion }) {
  const editor = useRef(null)
  function insert(token) {
    const node = editor.current
    const at = node.selectionStart
    set({ prompt: form.prompt.slice(0, at) + token + form.prompt.slice(node.selectionEnd) })
    requestAnimationFrame(() => {
      node.focus()
      node.setSelectionRange(at + token.length, at + token.length)
    })
  }
  const { kind, prompt, messages, seconds, ratio, size } = form
  const config = configs[kind]
  const isVideo = kind === 'video'
  const agnesImage = kind === 'image' && config?.protocol === 'agnesImage'
  const multi = isVideo && ['ark', 'json'].includes(config?.protocol)
  const first = kind !== 'text' && form.useFirst
  const last = isVideo && form.useLast
  const template = /{{[^{}\n]+}}|【待填写/.test(asText(form))
  const options = presets.filter(item => item.kind === kind)
  function frame(key, flag, label) {
    return <FrameChoice label={label} value={frames[key]} enabled={form[flag]} set={value => set({ [flag]: value })}
      update={file => selectFrame(key, file)}/>
  }
  return <>
    <KindTabs kind={kind} configs={configs} disabled={busy} choose={choose}/>
    <div className="ai-target">
      <div>{config ? <><strong>{config.model}</strong>
        <small>{providers[config.protocol].name} · {config.base}{endpoint(config, first, form.stream === true)}</small></> :
        <><strong>尚未设置{kinds[kind]}接口</strong><small>先填写服务地址、模型 ID 和密钥，再提交生成。</small></>}</div>
      <button className="btn small" disabled={busy} onClick={configure}><Settings2 size={15}/>接口设置</button>
    </div>
    {options.length > 0 && <label className="field">模型配置<select aria-label="切换模型配置" disabled={busy} value={config?.presetId || ''}
      onChange={event => switchPreset(event.target.value)}><option value="" disabled>选择已保存的模型配置</option>
      {options.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}</select></label>}
    {kind === 'text' ? <TextEditor {...{ form, set }}/> : messages ? messages.map((message, index) => <label key={index} className="field">{ROLES[message.role]}
      <textarea value={message.content} rows={3} aria-label={ROLES[message.role] + ' 消息 ' + (index + 1)} onChange={e =>
        set({ messages: messages.map((m, i) => i === index ? { ...m, content: e.target.value } : m) })}/></label>) :
      <label className="field">发送内容<textarea ref={editor} rows={draft ? 4 : 6} aria-label="发送内容" value={prompt} maxLength={120000}
        placeholder={kind === 'text' ? '写下创意、脚本或需要优化的提示词…' : '描述想生成的画面…'}
        onChange={e => set({ prompt: e.target.value })}/></label>}
    {template && <p className="ai-warning">还有未替换的占位符，请编辑上方内容。</p>}
    {form.reloaded && <p className="ai-warning">已载入历史文字和参数，使用当前接口。{form.needsFrames && (form.flashMode ? '请重新添加原请求素材。' : '原请求含图片，请重新选择要发送的帧。')}确认生成将提交新请求，可能再次计费。</p>}
    {kind === 'text' && <>
      <VisionAttachments items={form.attachments} missing={form.missingAttachments} add={addVision} remove={removeVision}
        {...{ clearMissing, setQuestion, busy }}/>
      <details className="ai-text-options"><summary>文字生成参数（可选）</summary><div className="ai-params">
        <label className="field">随机程度<input type="number" aria-label="文字温度" min="0" max={config?.protocol === 'anthropic' ? '1' : '2'} step="0.1"
          value={form.temperature} placeholder="按模型默认" onChange={event => set({ temperature: event.target.value })}/></label>
        <label className="field">输出上限（tokens）<input type="number" aria-label="文字输出上限" min="1" max="65536" step="1"
          value={form.maxTokens} placeholder="按模型默认" onChange={event => set({ maxTokens: event.target.value })}/></label>
      </div>
      <label className="check"><input type="checkbox" aria-label="逐段显示回复" checked={form.stream === true}
        onChange={event => set({ stream: event.target.checked })}/>逐段显示回复</label>
      <label className="check"><input type="checkbox" aria-label="按 JSON 结构回复" checked={form.structured === true}
        onChange={event => set({ structured: event.target.checked })}/>按 JSON 结构回复</label>
      {form.structured && <div className="ai-schema">
        <label className="field">JSON Schema<textarea rows="7" aria-label="JSON Schema" spellCheck="false" value={form.schemaText}
          placeholder='{"type":"object","properties":{...}}' onChange={event => set({ schemaText: event.target.value })}/></label>
        <div className="group-head"><p className="hint">只接受 object 根节点；每个 object 都要 properties，required 可省略但全部字段都必填，额外字段会被拒绝。可选值写 ["string","null"]。</p>
          <button type="button" className="link" onClick={() => set({ schemaText: JSON.stringify(EXAMPLE_SCHEMA, null, 2) })}>填入示例 Schema</button></div>
      </div>}
      <p className="hint">留空使用模型默认值。部分推理模型不接受随机程度参数，请按服务商要求填写。逐段显示需服务商支持所选文本协议的流式响应；关闭时收到完整回复后一次显示。</p></details>
    </>}
    {draft && <FlashFields {...{ form, set, draft, insert }} select={selectAsset}/>}
    {!draft && kind !== 'text' && <>
      <div className="ai-params">
        {agnesImage ? <>
          <label className="field">图片尺寸<select aria-label="生成尺寸" value={['1K', '2K', '3K', '4K'].includes(size.toUpperCase()) ? size.toUpperCase() : '1K'}
            onChange={e => set({ size: e.target.value })}>{['1K', '2K', '3K', '4K'].map(value => <option key={value}>{value}</option>)}</select></label>
          <label className="field">画幅<select aria-label="生成画幅" value={RATIOS.includes(ratio) ? ratio : '1:1'}
            onChange={e => set({ ratio: e.target.value })}>{RATIOS.map(value => <option key={value}>{value}</option>)}</select></label>
        </> : multi ? <label className="field">画幅<select aria-label="生成画幅" value={ratio} onChange={e => set({ ratio: e.target.value })}>
          <option value="">按模型默认</option>{RATIOS.map(r => <option key={r}>{r}</option>)}
        </select></label> : <label className="field">尺寸（可选）<input aria-label="生成尺寸" placeholder={isVideo ? '如 720x1280' : '如 1024x1024'}
          value={size} list="ai-sizes" onChange={e => set({ size: e.target.value })}/>
          <datalist id="ai-sizes">{(isVideo ? ['720x1280','1280x720','1024x1792','1792x1024'] : ['1024x1024','1024x1536','1536x1024']).map(s => <option key={s}>{s}</option>)}</datalist>
        </label>}
        {isVideo && <label className="field">时长（秒）<input type="number" aria-label="生成秒数" value={seconds} placeholder="按模型默认"
          min="1" max="120" onChange={e => set({ seconds: e.target.value })}/></label>}
        {frame('first', 'useFirst', kind === 'image' ? '参考图' : '首帧')}
        {isVideo && (multi || last) && frame('last', 'useLast', '尾帧')}
      </div>
      {last && !multi && config && <p className="ai-warning">所选协议仅支持首帧。请切换到双帧接口，或取消尾帧并调整发送内容。</p>}
      {last && !first && <p className="ai-warning">发送尾帧时也需要首帧。</p>}
      {first && <p className="hint">只上传勾选的 PNG，每张上限 16 MB。{isVideo && !multi ? '部分模型要求首帧尺寸与视频一致。' : ''}</p>}
    </>}
    {notices?.length > 0 && <details className="ai-check"><summary>原镜头有 {notices.length} 项提示</summary>{notices.map(t => <p key={t}>{t}</p>)}</details>}
  </>
}

function HistoryList({ rows, offset, page, select }) {
  return <div className="ai-history">
    <div className="group-head"><p className="hint">结果与请求记录仅存本机，独立于提示词库备份。</p>
      <div className="buttons">
        <button className="link" disabled={!offset} onClick={() => page(offset - 30)}>上一页</button>
        <button className="link" disabled={rows.length < 30} onClick={() => page(offset + 30)}>下一页</button>
      </div>
    </div>
    {rows.length === 0 && <div className="blank"><History size={25}/>本页暂无生成记录</div>}
    {rows.map(row => {
      const Icon = icons[row.kind]
      return <button className="ai-row" key={row.id} onClick={() => select(row.id)}>
        <span className={'ai-icon ' + row.kind}><Icon size={18}/></span>
        <span><strong>{row.title}</strong><small>{formatDate(row.at, true)} · {row.model}</small></span>
        <span className={'ai-badge ' + row.state}>{states[row.state]}</span><ArrowRight size={15}/>
      </button>
    })}
  </div>
}

function Result({ job, file, usePrompt, apply, action, archive, saved, busy, studio, converse, understand, editImage, saveAsset, assetSaved }) {
  const url = useObjectUrl(file)
  const [extract, setExtract] = useState(false)
  const [decode, setDecode] = useState('')
  const answer = useRef(null)
  const { kind, request, text } = job
  let shown = text
  if (request.schema && typeof text === 'string' && text.trim()) {
    try { shown = JSON.stringify(JSON.parse(text), null, 2) } catch {}
  }
  const Icon = icons[kind]
  const streaming = running(job) && job.stream === true
  useEffect(() => {
    if (streaming && answer.current) answer.current.scrollTop = answer.current.scrollHeight
  }, [text, streaming])
  return <>
    <div className="ai-result-title">
      <span className={'ai-icon ' + kind}><Icon size={19}/></span>
      <div><strong>{job.title}</strong><small>{job.model} · {formatDate(job.at, true)}</small></div>
      <span className={'ai-badge ' + job.state}>{states[job.state]}</span>
    </div>
    {job.remote && <div className="ai-id">{job.protocol === 'agnes' ? '视频编号' : '任务编号'}　{job.remote}
      {job.taskId && <>　任务编号　{job.taskId}</>}
      {job.protocol === 'agnes' && <button className="link" onClick={() => action(async () => { await api.copy(job.remote); return '已复制视频编号' })}>复制视频编号</button>}</div>}
    {running(job) && !streaming && <div className="ai-working"><RefreshCw className="spinning" size={22}/>
      <strong>{job.state === 'uploading' ? '正在中转素材，尚未提交生成' : job.state === 'sending' ? '正在等待服务响应' : '正在查询原任务'}</strong>
      {job.progress != null && <span><progress max="100" value={job.progress}/>　{job.progress}%</span>}
      <p className="hint">关闭窗口后仍会在后台处理。可在「生成记录」查看进度。{job.remote ? '退出应用后需手动恢复查询。' : '收到结果或任务编号前请保持应用运行。'}</p>
    </div>}
    {streaming && <div className="ai-stream-note"><RefreshCw className="spinning" size={15}/>正在逐段接收回复… 已收下 {text?.length || 0} 字</div>}
    <Notice error={job.error}/>
    {text && <>
      <div className={'ai-answer' + (streaming ? ' streaming' : '')} ref={answer}>{shown}</div>
      {request.schema && job.state === 'done' && <p className="ai-schema-note">已按 JSON Schema 在本地校验通过。</p>}
      <div className="ai-actions">
        <button className="btn small" disabled={busy || streaming} onClick={() => action(async () => { await api.copy(text); return '已复制文本' })}><Copy size={15}/>复制文本</button>
        <button className="btn small" disabled={busy || saved || streaming} title="另存一条文本提示词，将遵循当前同步设置" onClick={archive}><Save size={15}/>{saved ? '已存入提示词库' : '存入提示词库'}</button>
        <button className="btn small" disabled={busy || streaming} onClick={converse}><MessageSquare size={15}/>继续对话</button>
        <button className="btn small" disabled={busy || streaming} onClick={() => usePrompt('text', '')}><Plus size={15}/>新对话</button>
        <button className="btn small" disabled={streaming} onClick={() => usePrompt('image', text)}>用作生图词<ArrowRight size={15}/></button>
        <button className="btn small" disabled={streaming} onClick={() => usePrompt('video', text)}>用作视频词<ArrowRight size={15}/></button>
      </div>
    </>}
    {url && (kind === 'image' ? <img src={url} className="ai-view" alt="生成图片预览" onError={() => setDecode('无法预览该图片。')}/> :
      <video className="ai-view" aria-label="生成视频预览" src={url} controls playsInline onError={() => setDecode('此视频无法在本机解码，可导出后用其他播放器打开。')}/>)}
    <Notice error={decode}/>
    {file && <div className="ai-actions">
      <button className="btn small" disabled={busy} onClick={() => action(async () => await api.ai.export(job.id) && '已导出原文件')}><Download size={15}/>导出 {job.ext.toUpperCase()}</button>
      {api.assets && <button className="btn small" disabled={busy || assetSaved} onClick={() => action(() => saveAsset())}><Save size={15}/>{assetSaved ? '已存入素材库' : '存入素材库'}</button>}
      {kind === 'image' ? <>
        <button className="btn small" disabled={busy} onClick={() => understand(file)}><ScanEye size={15}/>理解这张图片</button>
        <button className="btn small" disabled={busy} onClick={() => editImage(file)}>继续改图</button>
        <button className="btn small" disabled={busy} onClick={() => apply('first', file)}><Film size={15}/>设为首帧并进入视频</button>
        {studio && <button className="btn small" disabled={busy} onClick={() => apply('last', file)}>设为尾帧</button>}
      </> : <>
        <button className="btn small" disabled={busy} onClick={() => setExtract('next')}><ScanLine size={15}/>取帧续拍</button>
        <button className="btn small" disabled={busy} onClick={() => setExtract('vision')}><ScanEye size={15}/>取帧理解</button>
      </>}
    </div>}
    {extract && <Extract file={file} label={extract === 'vision' ? '理解图片' : '下一段首帧'} onClose={() => setExtract(false)}
      onChoose={frame => extract === 'vision' ? understand(null, frame) : apply('next', frame)}/>}
    <details className="ai-receipt" open={!running(job) && job.state !== 'done'}>
      <summary>查看提交内容和参数</summary>
      <p>{job.base}{endpoint(job, request.first, request.stream === true)}</p>
      <p>{job.source}　{params(request)}</p>
      {request.schema && <details className="ai-schema-receipt"><summary>本次 JSON Schema</summary>
        <pre>{JSON.stringify(request.schema, null, 2)}</pre></details>}
      {request.attachments?.length > 0 && <p>理解图片：{request.attachments.map(item => item.name).join('、')}（图片内容不保存在生成记录中）</p>}
      <div className="ai-original">{asText(request)}</div>
      <button className="link" onClick={() => usePrompt(kind, asText(request), request)}>载入文字和参数重新编辑<ArrowRight size={14}/></button>
    </details>
  </>
}

export function Generation({ seed = {}, notify, close, applyFrame, studio = false }) {
  const [form, change] = useState(() => init(seed))
  const drafts = useRef({})
  const [originals, setOriginals] = useState({})
  const frames = { first: form.first ?? originals.first, last: form.last ?? originals.last }
  const [configs, setConfigs] = useState({})
  const [presets, setPresets] = useState([])
  const conversations = useRef(new Map())
  const [setting, setSetting] = useState('')
  const [screen, setScreen] = useState(seed.history ? 'history' : 'compose')
  const [rows, setRows] = useState([])
  const [offset, setOffset] = useState(0)
  const [id, setId] = useState('')
  const [job, setJob] = useState(null)
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [remove, setRemove] = useState(false)
  const [replace, setReplace] = useState(null)
  const [saved, setSaved] = useState([])
  const [assetSaved, setAssetSaved] = useState([])
  const sending = useRef(false)
  const set = patch => { change(prev => ({ ...prev, ...patch })); setError('') }
  const config = configs[form.kind]
  const isVideo = form.kind === 'video'
  const first = form.kind !== 'text' && form.useFirst
  const last = isVideo && form.useLast
  const [relay, setRelay] = useState(null)
  const [imported, setImported] = useState(null)
  const draft = config?.protocol === 'agnes' ? flashDraft(form, frames) : null
  const textReady = form.kind !== 'text' || (!form.missingAttachments.length &&
    (!form.messages || form.messages.every(message => message.content.trim())))
  const valid = config && asText(form).trim() && textReady && (draft ? !!draft.spec :
    (!first || frames.first) && (!last || first && frames.last && ['ark', 'json'].includes(config.protocol)))
  useEffect(() => {
    if (form.kind !== 'image') return
    change(previous => {
      const size = imageSize(previous.size, config?.protocol)
      return previous.size === size ? previous : { ...previous, size }
    })
  }, [form.kind, config?.protocol])
  useEffect(() => {
    let live = true
    Promise.all([api.ai.profiles(), api.ai.presets()]).then(([value, options]) => {
      if (live) { setConfigs(value); setPresets(options) }
    }).catch(cause => { if (live) setError(errorText(cause)) })
    for (const key of ['first', 'last']) if (seed[key]) readFrame(seed[key]).then(blob => {
      if (live) setOriginals(prev => ({ ...prev, [key]: blob }))
    }).catch(cause => {
      if (live) setError((key === 'first' ? '首帧' : '尾帧') + '读取失败，请重新选择或取消勾选。' + errorText(cause))
    })
    return () => { live = false }
  }, [])
  useEffect(() => {
    if (screen === 'compose') return
    let live = true
    let ticket = 0
    async function read(changed, reason) {
      if (screen === 'result' && changed && changed !== id) return
      const turn = ++ticket
      try {
        if (reason) setError(reason)
        if (screen === 'history') {
          const next = await api.ai.history(offset)
          if (live && turn === ticket) setRows(next)
        } else {
          const next = await api.ai.detail(id)
          if (live && turn === ticket) setJob(next)
        }
      } catch (cause) { if (live) setError(errorText(cause)) }
    }
    const stop = api.ai.subscribe(read)
    read()
    return () => { live = false; stop() }
  }, [screen, offset, id])
  useEffect(() => {
    if (!job?.ext || job.id !== id || screen !== 'result') return
    let live = true
    api.ai.asset(id).then(({ bytes, ext }) => {
      if (live) setFile(new File([bytes], '生成结果.' + ext, { type: mediaTypes[ext] }))
    }).catch(cause => { if (live) setError(errorText(cause)) })
    return () => { live = false }
  }, [id, job?.ext, screen])
  function view(next, selection = '') {
    setError('')
    setScreen(next)
    setId(selection)
    setJob(null)
    setFile(null)
  }
  async function action(fn) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const message = await fn()
      if (typeof message === 'string') notify(message)
    } catch (cause) { setError(errorText(cause)) }
    finally { sending.current = false; setBusy(false) }
  }
  function selectFrame(key, input) {
    if (!input) return
    action(async () => {
      const blob = await loadPNG(input)
      set({ [key]: blob, [key === 'first' ? 'useFirst' : 'useLast']: true })
    })
  }
  function setQuestion(prompt) {
    if (!form.messages) { set({ prompt }); return }
    let index = form.messages.findLastIndex(message => message.role === 'user')
    if (index < 0) { setError('请先添加用户消息。'); return }
    set({ messages: form.messages.map((message, i) => i === index ? { ...message, content: prompt } : message) })
  }
  function addVision(files) {
    if (!files.length) return
    action(async () => {
      if (form.attachments.length + files.length > 4) throw new Error('最多添加 4 张理解图片。')
      const added = []
      for (let i = 0; i < files.length; i++) {
        const file = await visionImage(files[i])
        const expected = form.missingAttachments[i]
        added.push({ file, name: files[i].name.slice(0, 120), ...(expected ? { messageIndex: expected.messageIndex } : {}) })
      }
      const attachments = [...form.attachments, ...added]
      if (attachments.reduce((sum, item) => sum + item.file.size, 0) > 20 * 1024 * 1024) throw new Error('理解图片合计不能超过 20 MB。')
      set({ attachments, missingAttachments: form.missingAttachments.slice(added.length) })
    })
  }
  function switchPreset(id) {
    if (!id) return
    action(async () => { setConfigs(await api.ai.usePreset(id)) })
  }
  function changedConfigs(value) {
    setConfigs(value)
    api.ai.presets().then(setPresets).catch(cause => setError(errorText(cause)))
  }
  function choose(kind) {
    if (kind === form.kind) return
    // Keep role boundaries and manual frame choices when revisiting a tab.
    drafts.current[form.kind] = form
    change(drafts.current[kind] ?? init({ kind, prompt: asText(form), title: form.title, source: form.source,
      seconds: form.seconds, ratio: form.ratio }))
    setError('')
  }
  function selectAsset(file, audio, update) {
    if (!file) return
    action(async () => {
      if (audio && (!/\.(mp3|wav)$/i.test(file.name) || file.size > 32 * 1024 * 1024)) throw new Error('请选择 32 MB 内的 WAV 或 MP3。')
      update(audio ? file : await loadPNG(file))
    })
  }
  function submit(confirmation) {
    if (!valid || busy) return
    action(async () => {
      if (draft?.spec.localCount && !confirmation) {
        setRelay(await api.ai.relayInfo())
        return
      }
      setRelay(null)
      const messages = form.kind === 'text' && !form.messages && form.systemPrompt.trim() ?
        [{ role: 'system', content: form.systemPrompt.trim() }, { role: 'user', content: form.prompt }] : form.messages
      const lastUser = messages ? messages.findLastIndex(message => message.role === 'user') : 0
      const attachments = form.kind === 'text' ? await Promise.all(form.attachments.map(async item => ({
        name: item.name, messageIndex: item.messageIndex ?? lastUser, bytes: new Uint8Array(await item.file.arrayBuffer()),
      }))) : []
      const payload = draft ? await flashSubmission(draft.input, confirmation?.revision) : {
        prompt: form.prompt, messages, size: form.size, seconds: form.seconds, ratio: form.ratio,
        ...(form.kind === 'text' ? { attachments, temperature: form.temperature, maxTokens: form.maxTokens, stream: form.stream === true,
          ...(form.structured === true ? { schema: parseSchemaText(form.schemaText) } : {}) } : {}),
        first: first ? new Uint8Array(await frames.first.arrayBuffer()) : null,
        last: last ? new Uint8Array(await frames.last.arrayBuffer()) : null,
      }
      const submitted = await api.ai.submit({ ...payload, kind: form.kind, source: form.source,
        revision: config.revision, title: form.title || asText(form).trim().slice(0, 42) })
      if (form.kind === 'text') conversations.current.set(submitted, form.attachments.map((item, index) => ({
        ...item, messageIndex: attachments[index].messageIndex,
      })))
      view('result', submitted)
    })
  }
  function usePrompt(kind, prompt, request) {
    drafts.current[form.kind] = form
    const currentShot = !request && seed.source && job.source === seed.source
    const next = init({ title: job.title, source: job.source, kind, prompt,
      ...(currentShot ? { first: seed.first, last: seed.last, ratio: seed.ratio, seconds: seed.seconds } : {}) })
    change(request ? { ...next, messages: request.messages,
      size: request.mode ? '' : kind === 'image' ? imageSize(request.size, configs.image?.protocol) : request.size,
      seconds: request.seconds || '',
      ratio: request.ratio, flashMode: request.mode, seed: request.seed, reloaded: true,
      temperature: request.temperature ?? '', maxTokens: request.maxTokens ?? '', missingAttachments: request.attachments || [],
      stream: request.stream === true,
      structured: Boolean(request.schema), schemaText: request.schema ? JSON.stringify(request.schema, null, 2) : '',
      needsFrames: request.first || request.last || !!request.imageCount || !!request.audioCount } : next)
    view('compose')
  }
  function converse() {
    const messages = job.request.messages || [{ role: 'user', content: job.request.prompt }]
    if (messages.length + 2 > 32) { setError('对话已达到 32 条消息上限，请开始新对话或精简上下文。'); return }
    drafts.current[form.kind] = form
    const attachments = conversations.current.get(job.id) || []
    change({ ...init({ kind: 'text', title: job.title, source: job.source }),
      messages: [...messages, { role: 'assistant', content: job.text }, { role: 'user', content: '' }], conversation: true,
      temperature: job.request.temperature ?? '', maxTokens: job.request.maxTokens ?? '', attachments,
      stream: job.request.stream === true,
      structured: Boolean(job.request.schema), schemaText: job.request.schema ? JSON.stringify(job.request.schema, null, 2) : '',
      missingAttachments: attachments.length ? [] : job.request.attachments || [],
    })
    view('compose')
  }
  function understand(input, frame) {
    action(async () => {
      const source = input || new File([await readFrame(frame)], '视频帧.png', { type: 'image/png' })
      const file = await visionImage(source)
      drafts.current[form.kind] = form
      change(init({ kind: 'text', title: job.title + ' · 图片理解', source: job.source,
        prompt: '请分析这张图片的主体、画面细节和构图；如果有文字，请准确识别。',
        attachments: [{ name: source.name, file }],
      }))
      view('compose')
    })
  }
  function editImage(input) {
    action(async () => {
      const first = await loadPNG(input)
      if (first.size > 16 * 1024 * 1024) throw new Error('参考图转换后超过 16 MB，请缩小图片后重试。')
      drafts.current[form.kind] = form
      change({ ...init({ kind: 'image', title: job.title + ' · 改图', source: job.source,
        prompt: job.request.prompt || '请基于参考图进行修改，保留主体与构图。', ratio: job.request.ratio }),
        first, useFirst: true, size: imageSize(job.request.size, configs.image?.protocol),
      })
      view('compose')
    })
  }
  function archive() {
    action(async () => {
      const doc = savePrompt(null, { ...blankContent(), title: (job.title.slice(0, 130) + ' · 文本结果'), model: job.model.slice(0, 140), content: job.text })
      await api.change({ action: 'put', doc })
      setSaved(prev => [...prev, job.id])
      return '已新增文本提示词'
    })
  }
  async function saveAsset() {
    if (!job || !file || job.state !== 'done') throw new Error('仅完成的作品可存入素材库。')
    const media = await inspectAssetFile(file)
    const promptText = job.request.messages?.map(message => message.content).join('\n\n') || job.request.prompt || ''
    const result = await api.assets.add({ name: (job.title || '生成作品').slice(0, 120) + '.' + job.ext, original: media.original,
      thumb: media.thumb, width: media.width, height: media.height, signature: media.signature, mime: media.mime, origin: 'AI 生成',
      source: { type: 'generation', id: job.id },
      prompt: promptText ? { promptId: 'generation-' + job.id, versionId: 'current', title: job.title, model: job.model, body: promptText } : null })
    setAssetSaved(previous => [...new Set([...previous, job.id])])
    return result.duplicate ? '素材库已有相同原文件' : '已保存到创作素材'
  }
  function apply(key, value, confirmed = false) {
    if (!confirmed && key !== 'next' && studio[key]) { setReplace({ key, value }); return }
    action(async () => {
      const frame = key === 'next' ? value : await imageFrame(value)
      applyFrame(key, frame, job)
      close()
    })
  }
  const compose = screen === 'compose'
  const history = screen === 'history'
  const back = () => view(history ? 'compose' : 'history')
  return <Modal key={screen + id} wide title={compose ? 'AI 创作' : history ? '生成记录' : '生成结果'}
    onClose={() => { if (!busy) close() }}
    footer={<div className="ai-footer">
      {compose && config && <div className="ai-billing"><TriangleAlert size={16}/>{draft ? <FlashBill draft={draft}/> : <span>
        {form.kind === 'text' && form.attachments.length ? '发送文字、上下文与 ' + form.attachments.length + ' 张理解图片。' :
          first ? last ? '上传首帧和尾帧。' : isVideo ? '上传首帧。' : '上传参考图。' : '仅发送文字和参数。'}
        服务商可能{charges[form.kind]}，停止等待无法撤销计费。
      </span>}</div>}
      <Notice error={error}/>
      <div className="group-head">
        <button className="link" disabled={busy} onClick={back}>{history ? <><ArrowLeft size={15}/>返回创作</> : <><History size={16}/>生成记录</>}</button>
        <div className="buttons">
          {compose ? <>
            <button className="btn" disabled={busy} onClick={close}>取消</button>
            <button className="btn primary" disabled={busy || (config && !valid)} onClick={config ? () => submit() : () => setSetting(form.kind)}>
              <Sparkles size={16}/>{draft?.spec?.localCount ? '核对临时中转' : config ? '确认' + labels[form.kind] : '配置' + kinds[form.kind] + '接口'}</button>
          </> : <>
            {job && !running(job) && <button className="link warn" disabled={busy} onClick={() => setRemove(true)}><Trash2 size={15}/>删除记录</button>}
            {job && running(job) && <button className="btn" disabled={busy} onClick={() => action(() => api.ai.stop(job.id))}><Pause size={15}/>停止等待</button>}
            {job?.state === 'paused' && <>
              <button className="btn" disabled={busy} onClick={() => setSetting(job.kind)}>接口设置</button>
              <button className="btn primary" disabled={busy} onClick={() => action(async () => { await api.ai.resume(job.id, configs[job.kind]?.revision) })}><Play size={14}/>继续查询</button>
            </>}
            {job?.state !== 'paused' && <button className="btn primary" disabled={busy} onClick={() => view('compose')}><Plus size={16}/>继续创作</button>}
          </>}
        </div>
      </div>
    </div>}>
    {compose && <Request {...{ form, set, choose, configs, frames, selectFrame, busy, draft, selectAsset, presets, switchPreset, addVision, setQuestion }}
      removeVision={index => set({ attachments: form.attachments.filter((_, i) => i !== index) })}
      clearMissing={() => set({ missingAttachments: [], attachments: [] })} configure={() => setSetting(form.kind)}
      notices={form.source === seed.source ? seed.notices : null}/>}
    {history && <HistoryList rows={rows} offset={offset} page={setOffset} select={value => view('result', value)}/>}
    {job && <Result key={job.id} {...{ job, file, usePrompt, action, archive, apply, busy, studio, converse, understand, editImage, saveAsset }} saved={saved.includes(job.id)} assetSaved={assetSaved.includes(job.id)}/>}
    {relay && draft?.spec?.localCount > 0 && <RelayConfirm relay={relay} count={draft.spec.localCount} submit={() => submit(relay)} cancel={() => setRelay(null)}/>}
    {setting && <ModelSettings configs={configs} initialKind={setting} imported={imported} onChange={changedConfigs} close={() => { setSetting(''); setImported(null) }}/>}
    {(remove || replace) && <Modal title={remove ? '删除本机生成记录' : '替换已有参考帧'} onClose={() => { setRemove(false); setReplace(null) }}
      footer={<div className="buttons"><button className="btn" onClick={() => { setRemove(false); setReplace(null) }}>取消</button>
        <button className="btn danger" disabled={busy} onClick={() => {
          if (remove) action(async () => { await api.ai.remove(job.id); setRemove(false); setOffset(0); view('history') })
          else { apply(replace.key, replace.value, true); setReplace(null) }
        }}>确认{remove ? '删除' : '替换'}</button></div>}>
      <p>{remove ? '将删除本机的请求记录和生成结果，已入库文本、已采用的参考帧和导出文件仍保留。此操作无法撤销服务商任务。' :
        '当前镜头已有' + (replace.key === 'first' ? '首帧' : '尾帧') + '，确认用这张生成图替换吗？'}</p>
      {remove && <Notice error={error}/>}
    </Modal>}
  </Modal>
}
