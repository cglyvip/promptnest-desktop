import React, { useRef } from 'react'
import { ImagePlus, MessageSquare, ScanText, X } from 'lucide-react'
import { ROLES } from './domain.mjs'
import { useObjectUrl } from './frames.jsx'

const MiB = 1024 * 1024

// Understanding images stay in this creation window. Never place their bytes
// in prompt documents, backups, or localStorage.
export async function visionImage(file) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 60 * MiB) {
    throw new Error('请选择 60 MB 内的 PNG、JPEG 或 WebP 图片。')
  }
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width * bitmap.height > 36e6) throw new Error('图片超过 3600 万像素，请先缩小图片。')
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    if (blob?.size > 8 * MiB) blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    if (!blob || blob.size > 8 * MiB) throw new Error('理解图片处理后仍超过 8 MB，请缩小图片后重试。')
    return blob
  } finally { bitmap.close() }
}

function Attachment({ item, index, remove, busy }) {
  const url = useObjectUrl(item.file)
  return <div className="ai-vision-image">
    {url && <img src={url} alt={'理解图片 ' + (index + 1)}/>}
    <div><strong>{item.name}</strong><small>{(item.file.size / MiB).toFixed(2)} MB
      {item.messageIndex != null && ' · 消息 ' + (item.messageIndex + 1)}</small></div>
    <button className="icon-button" aria-label={'移除理解图片 ' + (index + 1)} disabled={busy} onClick={() => remove(index)}><X size={15}/></button>
  </div>
}

export function VisionAttachments({ items, missing, add, remove, clearMissing, setQuestion, busy }) {
  const input = useRef(null)
  return <section className="ai-vision" aria-label="图片理解">
    <div className="group-head"><strong><ImagePlus size={16}/> 图片理解 / 识别文字</strong>
      <button className="btn small" disabled={busy || items.length >= 4} onClick={() => input.current.click()}><ImagePlus size={15}/>添加图片</button></div>
    <input ref={input} type="file" hidden multiple aria-label="添加理解图片" accept="image/png,image/jpeg,image/webp"
      onChange={event => { add(Array.from(event.target.files)); event.target.value = '' }}/>
    {items.length > 0 && <div className="ai-vision-images">{items.map((item, index) =>
      <Attachment key={index} {...{ item, index, remove, busy }}/>)}</div>}
    {missing?.length > 0 && <div className="ai-warning">
      历史请求有 {missing.length} 张图片需要重新选择，请按原顺序添加：{missing.map(item => item.name).join('、')}。
      <button className="link" disabled={busy} onClick={clearMissing}>以纯文字继续</button>
    </div>}
    <p className="hint">最多 4 张，合计 20 MB；大图会缩至最长边 2048 像素。请使用支持看图的模型。图片仅在确认后发送，关闭创作窗口后需重新选择。</p>
    {items.length > 0 && <div className="buttons">
      <button className="link" disabled={busy} onClick={() => setQuestion('请逐字识别图片中的文字，按原有段落和表格顺序整理。看不清的内容请明确标注，不要补写。')}><ScanText size={14}/>识别图片文字</button>
      <button className="link" disabled={busy} onClick={() => setQuestion('请分析图片中的主体、场景、构图、光线、色彩和材质，写成一段可直接用于生图的中文提示词。')}><MessageSquare size={14}/>分析图片并写生图词</button>
    </div>}
  </section>
}

export function TextEditor({ form, set }) {
  const edit = (index, content) => set({ messages: form.messages.map((message, i) => i === index ? { ...message, content } : message) })
  const message = (item, index) => <label key={index} className="field">{ROLES[item.role]}
    <textarea rows={3} aria-label={ROLES[item.role] + ' 消息 ' + (index + 1)} maxLength={120000} value={item.content}
      onChange={event => edit(index, event.target.value)}/></label>
  if (!form.messages) return <>
    <label className="field">发送内容<textarea rows={6} aria-label="发送内容" value={form.prompt} maxLength={120000}
      placeholder="写作、问答、整理资料；添加图片后可识字、分析画面或生成提示词…" onChange={event => set({ prompt: event.target.value })}/></label>
    <details className="ai-text-options"><summary>系统指令（可选）</summary>
      <label className="field">系统指令<textarea rows={2} aria-label="系统指令" maxLength={16000} value={form.systemPrompt || ''}
        placeholder="例如：你是一位分镜编剧，请用中文给出可直接使用的结果。" onChange={event => set({ systemPrompt: event.target.value })}/></label>
    </details>
  </>
  if (!form.conversation) return form.messages.map(message)
  const last = form.messages.length - 1
  return <>
    <details className="ai-conversation"><summary>对话上下文 · {last} 条消息</summary>
      {form.messages.slice(0, -1).map(message)}</details>
    <label className="field">追问内容<textarea autoFocus rows={4} aria-label="追问内容" maxLength={120000} value={form.messages[last].content}
      placeholder="继续提问或提出修改要求；确认后会连同上方上下文发送。" onChange={event => edit(last, event.target.value)}/></label>
    <p className="hint">本次发送 {form.messages.length} 条消息。上下文会占用模型输入额度，最多 32 条、合计 12 万字。</p>
  </>
}
