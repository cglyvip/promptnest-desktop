import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, ImagePlus, Images, PackageOpen, Search, Trash2, Film, Settings2 } from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { Modal, Notice, IconButton } from './ui.jsx'
import { inspectAssetFile, signatureFromFile } from './asset-client.mjs'

const MAX_QUERY = 40 * 1024 * 1024

function bytesLabel(value) {
  if (value < 1024) return value + ' B'
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB'
  return (value / 1024 / 1024).toFixed(2) + ' MB'
}

function AssetImage({ id, variant = 'thumb', alt }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let live = true
    let created = ''
    api.assets.file(id, variant).then(({ bytes, mime }) => {
      if (!live) return
      created = URL.createObjectURL(new Blob([bytes], { type: mime }))
      setUrl(created)
    }).catch(() => { if (live) setUrl('') })
    return () => { live = false; if (created) URL.revokeObjectURL(created) }
  }, [id, variant])
  return url ? <img src={url} alt={alt}/> : <span className="asset-placeholder">{variant === 'thumb' ? <Images size={26}/> : null}</span>
}

function Preview({ asset, close }) {
  return <Modal title={asset.name} wide onClose={close}
    footer={<><button className="btn" onClick={close}>关闭</button><div className="buttons">
      <button className="btn" onClick={() => api.assets.exportFile(asset.id, 'thumb').catch(() => {})}><Download size={15}/>导出缩略图</button>
      <button className="btn primary" disabled={!asset.hasOriginal} onClick={() => api.assets.exportFile(asset.id, 'original').catch(() => {})}><Download size={15}/>导出原文件</button>
    </div></>}>
    <div className="asset-preview">{asset.kind === 'image' ? <AssetImage id={asset.id} variant="original" alt={asset.name}/> :
      <video controls playsInline aria-label="素材视频预览" src={undefined} ref={element => {
        if (!element || element.dataset.loaded) return
        element.dataset.loaded = '1'
        api.assets.file(asset.id, 'original').then(({ bytes, mime }) => {
          element.src = URL.createObjectURL(new Blob([bytes], { type: mime }))
        }).catch(() => {})
      }}/>}</div>
    <div className="asset-details"><strong>{asset.width} × {asset.height} · {bytesLabel(asset.size)} · {asset.mime}</strong>
      <span>{asset.origin || '本机素材'}{asset.source ? ' · 来源 ' + asset.source.type + ' ' + asset.source.id : ''}</span></div>
    {asset.prompt && <div className="asset-prompt"><strong>{asset.prompt.title}</strong><span>{asset.prompt.model}</span>
      <p>{asset.prompt.body}</p></div>}
  </Modal>
}

export function Assets({ notify, back }) {
  const [rows, setRows] = useState([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [preview, setPreview] = useState(null)
  const [querySignature, setQuerySignature] = useState(null)
  const input = useRef(null)
  const searchImage = useRef(null)
  const [signatureLabel, setSignatureLabel] = useState('')
  const [presets, setPresets] = useState([])

  async function refresh(filters = { q: query, kind }) {
    try {
      const next = await api.assets.list({ ...filters, ...(querySignature ? { signature: querySignature } : {}) })
      setRows(next)
      setSelected(current => next.find(item => item.id === current?.id) ?? next[0] ?? null)
    } catch (cause) { setError(errorText(cause)) }
  }
  useEffect(() => { refresh().catch(() => {}) }, [])
  useEffect(() => { api.assets.presets().then(setPresets).catch(() => {}) }, [])
  useEffect(() => {
    const timer = setTimeout(() => refresh({ q: query, kind }).catch(() => {}), 120)
    return () => clearTimeout(timer)
  }, [query, kind, querySignature])

  async function addFiles(files) {
    const list = Array.from(files || [])
    if (!list.length || busy) return
    setBusy(true); setError('')
    try {
      for (const file of list) {
        const media = await inspectAssetFile(file)
        await api.assets.add({ name: file.name, original: media.original, thumb: media.thumb, width: media.width,
          height: media.height, signature: media.signature, mime: media.mime, origin: '素材库导入' })
      }
      await refresh()
      notify('已保存 ' + list.length + ' 个素材')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  async function findSimilar(file) {
    if (!file || busy) return
    setBusy(true); setError('')
    try {
      if (file.size > MAX_QUERY) throw new Error('相似画面查询图片不能超过 40 MB。')
      const signature = await signatureFromFile(file)
      setQuerySignature(signature)
      setSignatureLabel(file.name)
      setQuery('')
      const next = await api.assets.list({ signature })
      setRows(next)
      setSelected(next[0] ?? null)
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  async function remove(asset) {
    if (!asset || busy) return
    setBusy(true); setError('')
    try {
      await api.assets.remove(asset.id)
      if (preview?.id === asset.id) setPreview(null)
      await refresh()
      notify('已删除本机素材')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  async function transfer(action) {
    if (busy) return
    setBusy(true); setError('')
    try {
      if (action === 'export') {
        const result = await api.assets.exportPack()
        if (result) notify('已导出素材迁移包 · ' + bytesLabel(result.bytes))
      } else {
        const result = await api.assets.importPack()
        if (result) {
          await refresh()
          setPresets(await api.assets.presets())
          notify('已导入 ' + result.assets + ' 个素材、' + result.presets + ' 个模型预设' +
            (result.missingCredentials.length ? '；' + result.missingCredentials.length + ' 个预设需要补充本机密钥' : ''))
        }
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  const title = useMemo(() => signatureLabel ? '相似画面 · ' + signatureLabel : '创作素材', [signatureLabel])
  return <main className="assets-page">
    <header className="studio-header assets-header">
      <div className="inline"><IconButton label="返回资料库" onClick={back}><ArrowLeft size={18}/></IconButton><h2>{title}</h2></div>
      <div className="buttons assets-transfer">
        <button className="btn small" disabled={busy} onClick={() => transfer('import')}><PackageOpen size={15}/>导入迁移包</button>
        <button className="btn small" disabled={busy} onClick={() => transfer('export')}><Download size={15}/>导出迁移包</button>
        <button className="btn primary small" disabled={busy} onClick={() => input.current.click()}><ImagePlus size={15}/>添加素材</button>
      </div>
    </header>
    <div className="assets-toolbar">
      <label className="search"><Search size={17}/><input aria-label="搜索素材" placeholder="按名称、提示词、标签或来源检索" value={query}
        onChange={event => { setQuery(event.target.value); setQuerySignature(null); setSignatureLabel('') }}/></label>
      <select aria-label="素材类型" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部类型</option><option value="image">图片</option><option value="video">视频</option>
      </select>
      <button className="btn small" disabled={busy} onClick={() => searchImage.current.click()}><Images size={15}/>按相似画面查找</button>
      {querySignature && <button className="link" onClick={() => { setQuerySignature(null); setSignatureLabel(''); refresh().catch(() => {}) }}>清除相似筛选</button>}
      <span className="assets-count">{rows.length} 项</span>
    </div>
    <Notice error={error}/>
    <div className="assets-layout">
      <section className="assets-grid" aria-label="素材列表">
        {!rows.length && <div className="blank"><Images size={32}/><strong>{querySignature ? '没有找到相似画面' : '素材库还是空的'}</strong>
          <span>添加图片或视频后，可离线保存原件、缩略图和提示词关联。</span></div>}
        {rows.map(asset => <button key={asset.id} className={'asset-card' + (selected?.id === asset.id ? ' selected' : '')}
          onClick={() => setSelected(asset)} onDoubleClick={() => setPreview(asset)}>
          <div className="asset-thumb">{asset.hasThumb ? <AssetImage id={asset.id} variant="thumb" alt={asset.name}/> :
            <span className="asset-placeholder"><Film size={24}/></span>}
            {asset.kind === 'video' && <span className="asset-video-mark"><Film size={13}/>视频</span>}
            {asset.similarity != null && <span className="asset-score">{asset.similarity}% 相似</span>}</div>
          <strong>{asset.name}</strong><small>{asset.width} × {asset.height} · {bytesLabel(asset.size)}</small>
        </button>)}
      </section>
      <aside className="asset-side">
        {selected ? <>
          <div className="asset-side-head"><strong>{selected.name}</strong><IconButton label="删除素材" disabled={busy} onClick={() => remove(selected)}><Trash2 size={16}/></IconButton></div>
          <button className="asset-side-preview" onClick={() => setPreview(selected)}>
            {selected.kind === 'image' ? <AssetImage id={selected.id} variant="original" alt={selected.name}/> :
              <AssetImage id={selected.id} variant="thumb" alt={selected.name}/>}
          </button>
          <dl><div><dt>尺寸</dt><dd>{selected.width} × {selected.height}</dd></div>
            <div><dt>大小</dt><dd>{bytesLabel(selected.size)}</dd></div>
            <div><dt>格式</dt><dd>{selected.mime}</dd></div>
            <div><dt>来源</dt><dd>{selected.origin || '本机素材'}</dd></div>
            <div><dt>校验</dt><dd title={selected.sha256}>{selected.sha256.slice(0, 16)}…</dd></div></dl>
          {selected.prompt && <div className="asset-prompt"><strong>提示词 · {selected.prompt.title}</strong><span>{selected.prompt.model}</span>
            <p>{selected.prompt.body}</p></div>}
          {selected.tags.length > 0 && <div className="asset-tags">{selected.tags.map(tag => <span key={tag}>#{tag}</span>)}</div>}
          <div className="asset-side-actions">
            <button className="btn small" onClick={() => api.assets.exportFile(selected.id, 'thumb')}><Download size={14}/>导出缩略图</button>
            <button className="btn small" disabled={!selected.hasOriginal} onClick={() => api.assets.exportFile(selected.id, 'original')}><Download size={14}/>导出原文件</button>
          </div>
        </> : <div className="blank"><Images size={28}/><span>选择一项素材查看原图、来源和提示词。</span></div>}
      </aside>
    </div>
    {presets.length > 0 && <details className="assets-presets"><summary><Settings2 size={15}/>模型预设 · {presets.length} 套（不含密钥）</summary>
      <div className="asset-linker-list">{presets.map(preset => <span key={preset.id} className="asset-preset">{preset.kind} · {preset.name} · {preset.model}</span>)}</div>
      <p className="hint">迁移包只包含接口地址、协议和模型名称。导入后请在「AI 创作 → 接口设置」为需要的预设填写本机密钥。</p></details>}
    <input ref={input} hidden type="file" multiple aria-label="添加素材文件" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
      onChange={event => { addFiles(event.target.files); event.target.value = '' }}/>
    <input ref={searchImage} hidden type="file" aria-label="选择相似画面查询图" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
      onChange={event => { findSimilar(event.target.files[0]); event.target.value = '' }}/>
    {preview && <Preview asset={preview} close={() => setPreview(null)}/>}
  </main>
}
