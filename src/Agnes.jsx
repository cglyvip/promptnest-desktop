import React, { useState } from 'react'
import { ArrowUp, FileAudio, FileImage, Link2, Plus, X } from 'lucide-react'
import { flash, flashSpec } from './agnes.mjs'
import { useObjectUrl } from './frames.jsx'
import { IconButton, Modal, Notice } from './ui.jsx'

export function flashDraft(form, frames) {
  const mode = form.flashMode ?? (form.useFirst || form.useLast ? 'keyframe' : 'text')
  const input = { mode, seconds: form.seconds, ratio: form.ratio, seed: form.seed, prompt: form.prompt }
  if (mode === 'keyframe') {
    input.first = form.flashFirst ?? (form.useFirst ? frames.first : '')
    input.last = form.flashLast ?? (form.useLast ? frames.last : '')
  }
  if (mode === 'reference') {
    input.images = form.images || []
    input.audios = form.audios || []
  }
  try {
    if (mode === 'keyframe' && (form.useFirst && form.flashFirst == null && !frames.first ||
        form.useLast && form.flashLast == null && !frames.last)) {
      throw new Error('工作台参考帧尚未就绪，请等待、替换或移除。')
    }
    const spec = flashSpec(input, (value, audio) => {
      if (!(value instanceof Blob)) return false
      if (value.size > (audio ? 32 : 16) * 1024 * 1024) throw new Error('本机图片转为 PNG 后上限 16 MB，音频上限 32 MB。')
      return true
    })
    return { input, spec }
  } catch (cause) { return { input, error: cause.message } }
}

export async function flashSubmission(input, relayRevision) {
  const bytes = async value => value instanceof Blob ? new Uint8Array(await value.arrayBuffer()) : value
  const { first, last, images = [], audios = [] } = input
  return { ...input, first: await bytes(first), last: await bytes(last), relayRevision,
    images: await Promise.all(images.map(bytes)), audios: await Promise.all(audios.map(bytes)) }
}

function Asset({ label, value, update, remove, audio, token, insert, move, select }) {
  const local = value instanceof Blob
  const preview = useObjectUrl(local ? value : null)
  const Icon = audio ? FileAudio : FileImage
  return <div className="flash-asset">
    <div className="flash-label">
      <strong>{label}</strong>
      {token && <button className="link" title="插入发送内容" onClick={() => insert(token)}><Plus size={13}/>{token}</button>}
      <span className="flash-spacer"/>
      {move && <IconButton label={'上移' + label} onClick={move}><ArrowUp size={15}/></IconButton>}
      <IconButton label={'移除' + label} onClick={remove}><X size={15}/></IconButton>
    </div>
    <div className="flash-media">
      {local ? audio ? <audio aria-label={label + '试听'} src={preview || undefined} controls/> :
        <><img alt={label + '预览'} src={preview || undefined}/><span>本机 PNG · {Math.ceil(value.size / 1024)} KB</span></> :
        <><Link2 size={16}/><input aria-label={label + '素材地址'} autoComplete="off" type="url" placeholder="HTTPS 素材直链" spellCheck={false}
          value={value || ''} onChange={e => update(e.target.value.trim())}/></>}
      <label className="btn small"><Icon size={15}/>{local ? '更换' : '本机'}
        <input type="file" hidden aria-label={'选择本机' + label} accept={audio ? '.mp3,.wav' : 'image/jpeg,image/png,image/webp'}
          onChange={e => { select(e.target.files[0], audio, update); e.target.value = '' }}/>
      </label>
    </div>
  </div>
}

export function FlashFields({ form, set, draft, select, insert }) {
  const { input, error } = draft
  const { mode, seconds, ratio, seed, images, audios } = input
  function list(key, name, values, limit) {
    const audio = key === 'audios'
    const update = next => set({ [key]: next })
    return <div className="flash-list">
      <div className="group-head"><strong>{name} · {values.length}/{limit}</strong>
        <button className="link" disabled={values.length >= limit} onClick={() => update([...values, ''])}><Plus size={14}/>添加{name}</button>
      </div>
      {values.map((value, index) => <Asset key={index} label={name + ' ' + (index + 1)} value={value} audio={audio}
        token={'<' + (audio ? 'Audio' : 'Picture') + ' ' + (index + 1) + '>'} insert={insert} select={select}
        update={item => update(values.with(index, item))} remove={() => update(values.filter((_, i) => i !== index))}
        move={index > 0 ? () => update(values.with(index - 1, value).with(index, values[index - 1])) : null}/>)}
    </div>
  }
  const missingRatio = ratio && !flash.ratios.includes(ratio)
  return <div className="flash-fields">
    <div className="flash-modes" role="group" aria-label="视频生成模式">
      {Object.entries(flash.modes).map(([key, label]) => <button key={key} aria-pressed={key === mode}
        onClick={() => set({ flashMode: key })}>{label}</button>)}
    </div>
    <div className="ai-params">
      <label className="field">画幅 · 720P<select aria-label="生成画幅" value={ratio || '16:9'} onChange={e => set({ ratio: e.target.value })}>
        {missingRatio && <option disabled value={ratio}>{ratio} · 需更换</option>}
        {flash.ratios.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label className="field">时长（4–12 秒）<input aria-label="生成秒数" type="number" min="4" max="12" step="1"
        value={seconds ?? ''} placeholder="默认 5 秒" onChange={e => set({ seconds: e.target.value })}/></label>
      <label className="field">随机种子（可选）<input aria-label="随机种子" placeholder="随机" value={seed ?? ''} maxLength={17}
        onChange={e => set({ seed: e.target.value })}/></label>
    </div>
    {mode === 'keyframe' && <div className="flash-grid">{['first', 'last'].map((key, i) => {
      const update = value => set({ [i ? 'flashLast' : 'flashFirst']: value })
      return <Asset key={key} value={input[key]} label={i ? '尾帧' : '首帧'} select={select} update={update} remove={() => update('')}/>
    })}</div>}
    {mode === 'reference' && <>
      <div className="flash-grid">{list('images', '图片', images, 5)}{list('audios', '音频', audios, 3)}</div>
      <p className="hint">点击素材编号插入提示词。更改顺序后请重新核对编号。可单独使用图片或音频，不支持参考视频。</p>
    </>}
    {mode !== 'text' && <p className="hint">直链需保持公网可读至生成完成。本机图片、MP3 或 WAV 需要临时中转，确认前不会上传。</p>}
    {form.source?.startsWith('镜头 ') && <p className="hint">修改参数后，请核对上方提示词里的画幅和动作时间。</p>}
    <Notice error={error}/>
  </div>
}

export function FlashBill({ draft }) {
  const { spec, input } = draft
  if (!spec) return <span>请核对{flash.modes[input.mode]}参数及素材。未提交生成。</span>
  const media = spec.mode === 'text' ? '无附件' : spec.mode === 'reference' ?
    spec.imageCount + ' 张图、' + spec.audioCount + ' 段音频' : [spec.first && '首帧', spec.last && '尾帧'].filter(Boolean).join('和')
  return <span>{media} · 720P · {spec.ratio} · {spec.seconds} 秒 · 按刊例价估算 USD {(spec.seconds * 0.025).toFixed(3)}。
    {spec.localCount > 0 && '需中转 ' + spec.localCount + ' 个本机文件。'}优惠及实扣以平台为准，停止等待无法撤销计费。</span>
}
export function RelayConfirm({ relay, submit, cancel, count }) {
  const [ack, setAck] = useState(false)
  return <Modal title="确认临时中转" onClose={cancel} footer={<div className="buttons">
    <button className="btn" onClick={cancel}>返回</button>
    <button className="btn primary" disabled={!ack} onClick={submit}>上传并确认生成视频</button>
  </div>}>
    <p>将通过本机 Agnes 中转工具把 {count} 个文件上传到 <strong>{relay.origin}</strong>，再将直链和提示词提交给 {flash.model}。生成可能计费。</p>
    <p className="ai-warning">持有链接的人可以访问素材。保留时间和清理由中转服务决定，停止等待或删除记录不会删除远端素材。</p>
    <label className="check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)}/>允许本次公开中转所选素材</label>
  </Modal>
}
