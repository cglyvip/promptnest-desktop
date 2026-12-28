import React, { useState, useEffect, useRef } from 'react'
import { ImagePlus, Film, Download, X, StepForward, StepBack, ScanEye, ArrowRight } from 'lucide-react'
import { IconButton, Modal, Notice } from './ui.jsx'
import { api, errorText } from './bridge.mjs'

let database
function assets() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('promptnest-local-frames', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('frames')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return database
}

async function access(mode, callback) {
  const db = await assets()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('frames', mode)
    const request = callback(transaction.objectStore('frames'))
    transaction.oncomplete = () => resolve(request?.result)
    transaction.onabort = () => reject(transaction.error ?? new Error('图片存储失败。'))
  })
}

export async function removeUnused(shots, removed) {
  const retained = new Set(shots.flatMap(shot => [shot.first?.hash, shot.last?.hash]))
  const keys = removed.filter(key => key && !retained.has(key))
  if (keys.length) await access('readwrite', store => { for (const key of keys) store.delete(key) })
}

async function storeFrame(source, name, origin) {
  const width = source.videoWidth || source.width
  const height = source.videoHeight || source.height
  if (!width || !height) throw new Error('当前画面还未解码，请移动一次时间轴后再试。')
  if (width * height > 36e6 || width > 12000 || height > 12000) throw new Error('画面太大，请缩小到 3600 万像素以内。')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d').drawImage(source, 0, 0, width, height)
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('未能导出 PNG，请重新选择画面。')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  await access('readwrite', store => store.put(blob, hash))
  return { hash, name, width, height, origin }
}

export function readFrame(frame) {
  return access('readonly', store => store.get(frame.hash)).then(result => {
    if (!result) throw new Error('本机缺少此帧，请重新选择。')
    return result
  })
}

export async function imageFrame(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('支持 PNG、JPG 和 WebP 图片。')
  if (file.size > 60 * 1024 * 1024) throw new Error('请选择小于 60 MB 的图片。')
  const bitmap = await createImageBitmap(file)
  try { return await storeFrame(bitmap, file.name, '图片') }
  finally { bitmap.close() }
}

export function useObjectUrl(file) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!file) { setUrl(''); return }
    const value = URL.createObjectURL(file)
    setUrl(value)
    return () => URL.revokeObjectURL(value)
  }, [file])
  return url
}

export function Extract({ file, onClose, onChoose, label }) {
  const url = useObjectUrl(file)
  const ref = useRef(null)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  function seek(seconds) {
    const video = ref.current
    if (!Number.isFinite(video.duration) || !video.duration) return
    video.pause()
    const value = Math.max(0, Math.min(video.duration - 0.001, seconds))
    setPosition(value)
    setReady(false)
    video.currentTime = value
  }
  async function capture() {
    const video = ref.current
    if (busy || !ready || video.seeking || video.readyState < 2) return
    setBusy(true)
    try {
      video.pause()
      const time = video.currentTime.toFixed(3)
      const frame = await storeFrame(video, file.name, '视频取帧 · ' + time + ' 秒')
      onChoose(frame)
      onClose()
    } catch (cause) { setError(errorText(cause)); setBusy(false) }
  }
  return <Modal title={'从视频截取' + label} wide onClose={() => { if (!busy) onClose() }}
    footer={<><button className="btn" disabled={busy} onClick={onClose}>取消</button>
      <button className="btn primary" disabled={!ready || busy} onClick={capture}>用当前画面作{label}</button></>}>
    {url && <video ref={ref} className="film-source" src={url} preload="auto" muted playsInline
      onError={() => { setReady(false); setError('此视频解码失败，请换用支持的 MP4、WebM 或导入截图。') }}
      onLoadedMetadata={e => {
        const seconds = e.currentTarget.duration
        if (!Number.isFinite(seconds) || seconds <= 0) { setError('视频时长无效，请改用静帧图片。'); return }
        setDuration(seconds)
        seek(seconds)
      }}
      onLoadedData={e => { if (!e.currentTarget.seeking && e.currentTarget.duration > 0) setReady(true) }}
      onSeeked={e => { setPosition(e.currentTarget.currentTime); setReady(e.currentTarget.readyState >= 2) }}
      onCanPlay={e => { if (!e.currentTarget.seeking && Number.isFinite(e.currentTarget.duration)) setReady(true) }}
    />}
    <Notice error={error}/>
    {duration > 0 && <>
      <input className="scrub" aria-label="视频时间" type="range" value={position} min="0" max={duration} step="0.001" disabled={busy}
        onChange={event => seek(Number(event.target.value))}/>
      <div className="group-head"><div className="buttons">
        <button className="btn small" disabled={busy} onClick={() => seek(0)}>片头</button>
        <IconButton label="回退 0.04 秒" disabled={busy} onClick={() => seek(position - 0.04)}><StepBack size={16}/></IconButton>
        <IconButton label="前进 0.04 秒" disabled={busy} onClick={() => seek(position + 0.04)}><StepForward size={16}/></IconButton>
        <button className="btn small" disabled={busy} onClick={() => seek(duration)}>片尾</button>
      </div><span className="timecode">{position.toFixed(3)} / {duration.toFixed(3)} 秒</span></div>
      <p className="hint">已定位到片尾附近。如果画面转黑、模糊或有残影，向前微调，选取清楚且动作连贯的一帧。</p>
    </>}
  </Modal>
}

function Frame({ frame, name, label, update, notify }) {
  const [blob, setBlob] = useState(null)
  const [error, setError] = useState('')
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [large, setLarge] = useState(false)
  const url = useObjectUrl(blob)
  const chooseImage = useRef(null)
  const chooseVideo = useRef(null)
  const turn = useRef(0)
  useEffect(() => {
    let active = true
    setBlob(null)
    setError('')
    if (frame) access('readonly', store => store.get(frame.hash)).then(result => {
      if (!active) return
      if (!result) setError('本机缺少此帧，请重新选择。')
      else setBlob(result)
    }).catch(cause => { if (active) setError(errorText(cause)) })
    return () => { active = false }
  }, [frame?.hash])
  useEffect(() => () => { turn.current++ }, [])
  async function accept(input) {
    if (!input || busy) return
    if (input.type.startsWith('video/')) { setFile(input); return }
    const current = ++turn.current
    setBusy(true)
    setError('')
    try {
      const result = await imageFrame(input)
      if (current === turn.current) update(result)
    } catch (cause) {
      setError('无法读取图片。' + errorText(cause))
    } finally { setBusy(false) }
  }
  async function download() {
    try {
      if (api.saveFrame) {
        const ok = await api.saveFrame(new Uint8Array(await blob.arrayBuffer()), name)
        if (ok) notify('已保存原尺寸 PNG')
      } else {
        const a = document.createElement('a')
        a.download = label + '.png'
        a.href = url
        a.click()
      }
    } catch (cause) { setError(errorText(cause)) }
  }
  return <div className="frame-unit">
    <div className="group-head"><strong>{label}</strong>{frame && <div className="buttons compact">
      <IconButton label={'导出' + label} disabled={!blob || busy} onClick={download}><Download size={15}/></IconButton>
      <IconButton label={'移除' + label} disabled={busy} onClick={() => update(null)}><X size={15}/></IconButton>
    </div>}</div>
    <button className={'frame-surface' + (frame ? ' filled' : '')} disabled={busy}
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); accept(e.dataTransfer.files[0]) }}
      onClick={() => url ? setLarge(true) : chooseImage.current.click()}>
      {url ? <><img alt={label} src={url}/><span className="zoom"><ScanEye size={16}/></span></> :
        <><ImagePlus size={23}/>{busy ? '正在读取' : '拖入图片或视频'}</>}
    </button>
    {frame && <div className="frame-info" title={frame.name}>{frame.width} × {frame.height} · {frame.origin}</div>}
    <div className="frame-actions">
      <button className="link" disabled={busy} onClick={() => chooseImage.current.click()}><ImagePlus size={14}/>{frame ? '换图' : '选图片'}</button>
      <button className="link" disabled={busy} onClick={() => chooseVideo.current.click()}><Film size={14}/>视频取帧</button>
    </div>
    <input ref={chooseImage} type="file" hidden aria-label={label + '图片'} accept="image/jpeg,image/png,image/webp" onChange={event => { accept(event.target.files[0]); event.target.value = '' }}/>
    <input ref={chooseVideo} type="file" hidden aria-label={label + '视频'} accept="video/*" onChange={event => { accept(event.target.files[0]); event.target.value = '' }}/>
    <Notice error={error}/>
    {large && <Modal title={label + ' · ' + frame.width + ' × ' + frame.height} wide onClose={() => setLarge(false)}>
      <img src={url} className="large-frame" alt={label + '放大预览'}/><div className="hint">{frame.name}</div></Modal>}
    {file && <Extract file={file} label={label} onChoose={update} onClose={() => setFile(null)}/>}
  </div>
}

export function Frames({ shot, patch, notify }) {
  return <div className={'frames' + (shot.stage === 1 ? ' single' : '')}>
    <Frame key={shot.id + 'first'} name="first" label="首帧" frame={shot.first} update={first => patch({ first })} notify={notify}/>
    {shot.stage === 2 ? <><ArrowRight size={17} className="between"/>
      <Frame key={shot.id + 'last'} name="last" label="尾帧" frame={shot.last} update={last => patch({ last })} notify={notify}/>
    </> : <p className="hint">选择已确认的成图。核对脸、手、文字和画面边缘，给动作留出空间。<br/><br/>视频生成后，点「接下一段」，可直接从成片截取衔接画面。</p>}
  </div>
}

