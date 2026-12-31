import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, ImagePlus, Images, PackageOpen, Search, Tag, Trash2, Film, Settings2 } from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { FormFooter, Modal, Notice, IconButton } from './ui.jsx'
import { inspectAssetFile, signatureFromFile } from './asset-client.mjs'
import { parseAssetTagText, toggleAssetTag } from './asset-tags.mjs'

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

function TagEditor({ asset, close, save, busy }) {
  const [text, setText] = useState(asset.tags.join('，'))
  const [error, setError] = useState('')
  async function submit() {
    try {
      setError('')
      await save(parseAssetTagText(text))
    } catch (cause) { setError(errorText(cause)) }
  }
  return <Modal title={'编辑标签 · ' + asset.name} onClose={close} onSave={submit}
    footer={<FormFooter error={error} busy={busy} onClose={close} onSave={submit} label="保存标签"/>}>
    <label className="field">素材标签
      <input aria-label="素材标签" value={text} onChange={event => setText(event.target.value)}
        placeholder="例如：产品图，暖色，封面" autoComplete="off"/>
    </label>
    <p className="hint">用逗号、顿号或换行分隔，最多 24 个标签、每个 48 个字符；清空后保存会移除全部标签。</p>
  </Modal>
}

const tagActions = { rename: '重命名', merge: '合并', remove: '移除' }

function TagManager({ tags, initialTag, close, applied, reload }) {
  const [from, setFrom] = useState(initialTag)
  const [action, setAction] = useState('rename')
  const [name, setName] = useState('')
  const [target, setTarget] = useState('')
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const source = tags.some(tag => tag.name === from) ? from : ''
  const destinations = tags.filter(tag => tag.name !== source)
  const destination = destinations.some(tag => tag.name === target) ? target : ''
  const dismiss = () => { if (!busy) close() }

  async function review() {
    if (busy) return
    setBusy(true); setError('')
    try {
      setPreview(await api.assets.previewTagChange({ action, from: source, to: action === 'rename' ? name : destination }))
    } catch (cause) {
      setError(errorText(cause))
      await reload()
    } finally { setBusy(false) }
  }

  async function confirmChange() {
    if (!preview || busy) return
    setBusy(true)
    const { action, from, to, revision } = preview
    try {
      const result = await api.assets.applyTagChange({ action, from, to }, revision)
      applied(preview, result.updated)
    } catch (cause) {
      setPreview(null)
      setError(errorText(cause))
      await reload()
    } finally { setBusy(false) }
  }

  return <Modal title="管理素材标签" onClose={dismiss} footer={<>
    <button className="link" disabled={busy} onClick={dismiss}>取消</button>
    {preview ? <div className="buttons">
      <button className={'btn ' + (action === 'remove' ? 'danger' : 'primary')} disabled={busy}
        onClick={confirmChange}>确认{tagActions[action]}</button>
      <button className="btn" disabled={busy} onClick={() => setPreview(null)}>返回修改</button>
    </div> : <div className="buttons">
      <button className="btn primary" disabled={busy || !source || (action === 'merge' && !destination)}
        onClick={review}>核对影响</button>
    </div>}
  </>}>
    <p className="hint">操作范围是本机整个素材库，包括当前筛选之外的素材。只修改标签，保留素材文件和提示词。</p>
    {preview ? <section className="asset-tag-review" aria-label="影响范围" aria-live="polite">
      <h3>{action === 'remove' ? '从全库移除「' + preview.from + '」' :
        '将「' + preview.from + '」' + (action === 'merge' ? '合并到' : '重命名为') + '「' + preview.to + '」'}</h3>
      <p>将修改 <strong>{preview.affected}</strong> 项素材{action === 'merge' && <>，其中 {preview.overlap} 项已含目标标签，合并后共 {preview.finalCount} 项使用该标签</>}。</p>
      <div className="asset-tag-examples"><span>{preview.affected > preview.examples.length ? '部分受影响的素材' : '受影响的素材'}</span>
        {preview.examples.map((item, index) => <strong key={index} title={item}>{item}</strong>)}
      </div>
      {action !== 'rename' && <p className="warn">确认后无法一键撤销，请核对标签和数量。</p>}
    </section> : <>
      <label className="field">原标签
        <select aria-label="原标签" data-focus disabled={busy} value={source}
          onChange={event => { setFrom(event.target.value); setTarget(''); setError('') }}>
          <option value="">选择要管理的标签</option>
          {tags.map(tag => <option key={tag.name} value={tag.name}>{tag.name} · {tag.count} 项</option>)}
        </select>
      </label>
      <div className="segmented asset-tag-actions" role="group" aria-label="标签操作">
        {Object.entries(tagActions).map(([key, label]) => <button key={key} className={action === key ? 'active' : ''}
          disabled={busy || (key === 'merge' && tags.length < 2)} aria-pressed={action === key}
          onClick={() => { setAction(key); setError('') }}>{label}</button>)}
      </div>
      {action === 'rename' && <label className="field">新标签名
        <input aria-label="新标签名" value={name} disabled={busy} autoComplete="off" placeholder="输入一个新名称，最多 48 个字符"
          onChange={event => { setName(event.target.value); setError('') }}/>
      </label>}
      {action === 'merge' && <label className="field">合并到
        <select aria-label="合并到" disabled={busy || !source} value={destination}
          onChange={event => { setTarget(event.target.value); setError('') }}>
          <option value="">选择已有标签</option>
          {destinations.map(tag => <option key={tag.name} value={tag.name}>{tag.name} · {tag.count} 项</option>)}
        </select>
      </label>}
      {action === 'remove' && <p className="note warn">将从所有使用该标签的素材中移除它，其他标签不变。</p>}
      <Notice error={error}/>
    </>}
  </Modal>
}

export function Assets({ notify, back }) {
  const [rows, setRows] = useState([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [tag, setTag] = useState('')
  const [alsoTag, setAlsoTag] = useState('')
  const [sort, setSort] = useState('newest')
  const [orientation, setOrientation] = useState('')
  const [minSimilarity, setMinSimilarity] = useState('')
  const [allTags, setAllTags] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [checked, setChecked] = useState(() => new Set())
  const [bulkText, setBulkText] = useState('')
  const [preview, setPreview] = useState(null)
  const [tagEditor, setTagEditor] = useState(null)
  const [managingTags, setManagingTags] = useState(false)
  const [querySignature, setQuerySignature] = useState(null)
  const [similarTo, setSimilarTo] = useState(null)
  const input = useRef(null)
  const searchImage = useRef(null)
  const [signatureLabel, setSignatureLabel] = useState('')
  const [presets, setPresets] = useState([])

  async function loadTagCounts() {
    try {
      const counts = await api.assets.tagCounts()
      setAllTags(counts)
      setTag(current => current && !counts.some(item => item.name === current) ? '' : current)
      setAlsoTag(current => current && !counts.some(item => item.name === current) ? '' : current)
    } catch (cause) { setError(errorText(cause)) }
  }

  async function refresh(filters = { q: query, kind, tag, tags: alsoTag ? [alsoTag] : [], orientation, sort }) {
    try {
      const floor = minSimilarity === '' ? null : Number(minSimilarity)
      const next = await api.assets.list({ ...filters, ...(querySignature ? { signature: querySignature } : {}),
        ...(similarTo ? { similarTo } : {}),
        ...(querySignature || similarTo ? Number.isFinite(floor) ? { minSimilarity: Math.max(0, Math.min(100, floor)) } : {} : {}) })
      setRows(next)
      setSelected(current => next.find(item => item.id === current?.id) ?? next[0] ?? null)
      setChecked(current => new Set([...current].filter(id => next.some(item => item.id === id))))
    } catch (cause) { setError(errorText(cause)) }
  }
  useEffect(() => { refresh().catch(() => {}) }, [])
  useEffect(() => { loadTagCounts(); api.assets.presets().then(setPresets).catch(() => {}) }, [])
  useEffect(() => {
    const timer = setTimeout(() => refresh({ q: query, kind, tag, tags: alsoTag ? [alsoTag] : [], orientation, sort }).catch(() => {}), 120)
    return () => clearTimeout(timer)
  }, [query, kind, tag, alsoTag, orientation, sort, minSimilarity, querySignature, similarTo])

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
      setSimilarTo(null)
      setSignatureLabel(file.name)
      setQuery('')
      setTag('')
      setAlsoTag('')
      setKind('')
      setOrientation('')
      setMinSimilarity('')
      const next = await api.assets.list({ signature })
      setRows(next)
      setSelected(next[0] ?? null)
      setChecked(new Set())
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  async function findSimilarTo(asset) {
    if (!asset?.hasSignature || busy) return
    setBusy(true); setError('')
    try {
      setQuerySignature(null)
      setSimilarTo(asset.id)
      setSignatureLabel(asset.name)
      setQuery('')
      setTag('')
      setAlsoTag('')
      setKind('')
      setOrientation('')
      setMinSimilarity('')
      const next = await api.assets.list({ similarTo: asset.id })
      setRows(next)
      setSelected(next[0] ?? null)
      setChecked(new Set())
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  function clearSimilar() {
    setQuerySignature(null)
    setSimilarTo(null)
    setSignatureLabel('')
    setMinSimilarity('')
  }

  async function remove(asset) {
    if (!asset || busy) return
    setBusy(true); setError('')
    try {
      await api.assets.remove(asset.id)
      if (preview?.id === asset.id) setPreview(null)
      await refresh()
      await loadTagCounts()
      notify('已删除本机素材')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  async function saveTags(tags) {
    if (!tagEditor || busy) return
    setBusy(true); setError('')
    try {
      await api.assets.update(tagEditor.id, { tags })
      setTagEditor(null)
      await refresh()
      await loadTagCounts()
      notify('已保存素材标签')
    } catch (cause) { setError(errorText(cause)); throw cause }
    finally { setBusy(false) }
  }

  async function bulkTags(mode) {
    if (!checked.size || busy) return
    setBusy(true); setError('')
    try {
      const tags = parseAssetTagText(bulkText)
      if (!tags.length) throw new Error('请输入要添加或移除的标签。')
      const result = await api.assets.applyTags([...checked],
        mode === 'add' ? { add: tags } : { remove: tags })
      await refresh()
      await loadTagCounts()
      setChecked(new Set())
      setBulkText('')
      notify(result.updated ? (mode === 'add' ? '已为 ' : '已从 ') + result.updated + ' 项素材' +
        (mode === 'add' ? '添加标签' : '移除标签') : '所选素材的标签没有变化')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  function tagChangeApplied({ action, from, to }, updated) {
    const nextTag = tag === from ? to || '' : tag
    const second = alsoTag === from ? to || '' : alsoTag
    const nextAlsoTag = second === nextTag ? '' : second
    setTag(nextTag)
    setAlsoTag(nextAlsoTag)
    setManagingTags(false)
    setError('')
    loadTagCounts()
    refresh({ q: query, kind, tag: nextTag, tags: nextAlsoTag ? [nextAlsoTag] : [], orientation, sort })
    notify('已' + tagActions[action] + '标签，更新了 ' + updated + ' 项素材')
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
          await loadTagCounts()
          setPresets(await api.assets.presets())
          notify('已导入 ' + result.assets + ' 个素材、' + result.presets + ' 个模型预设' +
            (result.missingCredentials.length ? '；' + result.missingCredentials.length + ' 个预设需要补充本机密钥' : ''))
        }
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }

  const title = useMemo(() => signatureLabel ? '相似画面 · ' + signatureLabel : '创作素材', [signatureLabel])
  const similar = Boolean(querySignature || similarTo)
  return <main className="assets-page">
    <header className="studio-header assets-header">
      <div className="inline"><IconButton label="返回资料库" onClick={back}><ArrowLeft size={18}/></IconButton><h2 title={title}>{title}</h2></div>
      <div className="buttons assets-transfer">
        <button className="btn small" disabled={busy || !allTags.length} title={allTags.length ? '管理全库标签' : '先为素材添加标签'}
          onClick={() => setManagingTags(true)}><Tag size={15}/>管理标签</button>
        <button className="btn small" disabled={busy} onClick={() => transfer('import')}><PackageOpen size={15}/>导入迁移包</button>
        <button className="btn small" disabled={busy} onClick={() => transfer('export')}><Download size={15}/>导出迁移包</button>
        <button className="btn primary small" disabled={busy} onClick={() => input.current.click()}><ImagePlus size={15}/>添加素材</button>
      </div>
    </header>
    <div className="assets-toolbar">
      <label className="search"><Search size={17}/><input aria-label="搜索素材" placeholder="按名称、提示词、标签或来源检索" value={query}
        onChange={event => { setQuery(event.target.value); setQuerySignature(null); if (!similarTo) setSignatureLabel('') }}/></label>
      <select aria-label="素材类型" value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">全部类型</option><option value="image">图片</option><option value="video">视频</option>
      </select>
      <select aria-label="按标签筛选" value={tag} onChange={event => setTag(event.target.value)}>
        <option value="">全部标签</option>
        {allTags.map(item => <option key={item.name} value={item.name}>{item.name} · {item.count}</option>)}
      </select>
      <select aria-label="同时包含标签" value={alsoTag} onChange={event => setAlsoTag(event.target.value)}>
        <option value="">不再限标签</option>
        {allTags.map(item => <option key={item.name} value={item.name}>同时含 {item.name}</option>)}
      </select>
      <select aria-label="画面方向" value={orientation} onChange={event => setOrientation(event.target.value)}>
        <option value="">全部方向</option><option value="landscape">横向</option>
        <option value="portrait">纵向</option><option value="square">方形</option>
      </select>
      <select aria-label="素材排序" value={sort} disabled={similar} title={similar ? '相似结果按相似度排列' : undefined}
        onChange={event => setSort(event.target.value)}>
        <option value="newest">最新添加</option><option value="oldest">最早添加</option>
        <option value="updated">最近更新</option><option value="name">按名称</option>
        <option value="largest">文件从大到小</option><option value="smallest">文件从小到大</option>
      </select>
      {similar && <label className="asset-min-sim">相似度 ≥
        <input aria-label="最低相似度" type="number" min="0" max="100" step="1" placeholder="0"
          value={minSimilarity} onChange={event => setMinSimilarity(event.target.value)}/>%</label>}
      <button className="btn small" disabled={busy} onClick={() => searchImage.current.click()}><Images size={15}/>按相似画面查找</button>
      <button className="btn small" disabled={!rows.length} onClick={() => setChecked(new Set(rows.map(item => item.id)))}>全选结果</button>
      {similar && <button className="link" onClick={clearSimilar}>清除相似筛选</button>}
      <span className="assets-count">{rows.length} 项</span>
    </div>
    {checked.size > 0 && <div className="assets-bulk" role="group" aria-label="批量整理">
      <strong><Tag size={14}/>已选 {checked.size} 项</strong>
      <input aria-label="批量标签" placeholder="标签，用逗号分隔" value={bulkText} onChange={event => setBulkText(event.target.value)}/>
      <button className="btn small" disabled={busy} onClick={() => bulkTags('add')}>添加到所选</button>
      <button className="btn small" disabled={busy} onClick={() => bulkTags('remove')}>从所选移除</button>
      <button className="link" onClick={() => setChecked(new Set())}>清空选择</button>
    </div>}
    <Notice error={error}/>
    <div className="assets-layout">
      <section className="assets-grid" aria-label="素材列表">
        {!rows.length && <div className="blank"><Images size={32}/><strong>{similar ? '没有找到相似画面' : '素材库还是空的'}</strong>
          <span>{similar ? '可以清除相似筛选，或换一张查询图再试。' : '添加图片或视频后，可离线保存原件、缩略图和提示词关联。'}</span></div>}
        {rows.map(asset => <div key={asset.id} className={'asset-card' + (selected?.id === asset.id ? ' selected' : '')}>
          <input type="checkbox" className="asset-check" aria-label={'选择素材 ' + asset.name} checked={checked.has(asset.id)}
            onChange={() => setChecked(current => toggleAssetTag(current, asset.id))}/>
          <button type="button" className="asset-card-main" aria-pressed={selected?.id === asset.id}
            onClick={() => setSelected(asset)} onDoubleClick={() => setPreview(asset)}>
            <div className="asset-thumb">{asset.hasThumb ? <AssetImage id={asset.id} variant="thumb" alt={asset.name}/> :
              <span className="asset-placeholder"><Film size={24}/></span>}
              {asset.kind === 'video' && <span className="asset-video-mark"><Film size={13}/>视频</span>}
              {asset.similarity != null && <span className="asset-score">{asset.similarity}% 相似</span>}</div>
            <strong>{asset.name}</strong><small>{asset.width} × {asset.height} · {bytesLabel(asset.size)}</small>
            {asset.tags.length > 0 && <span className="asset-card-tags">{asset.tags.slice(0, 3).map(item => '#' + item).join('  ')}</span>}
          </button>
        </div>)}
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
          <div className="asset-tag-section">
            <div className="asset-tag-head"><strong>标签</strong><button className="link" disabled={busy} onClick={() => setTagEditor(selected)}>编辑标签</button></div>
            {selected.tags.length > 0 ? <div className="asset-tags">{selected.tags.map(item =>
              <button key={item} type="button" className="asset-tag" title={'筛选标签 ' + item} onClick={() => setTag(item)}>#{item}</button>)}</div>
              : <span className="hint">还没有标签。添加标签后可以离线筛选，并可随迁移包一起导出。</span>}
          </div>
          {selected.hasSignature && <button className="btn small asset-similar" disabled={busy} onClick={() => findSimilarTo(selected)}><Images size={14}/>在本库找相似画面</button>}
          {selected.prompt && <div className="asset-prompt"><strong>提示词 · {selected.prompt.title}</strong><span>{selected.prompt.model}</span>
            <p>{selected.prompt.body}</p></div>}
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
    {tagEditor && <TagEditor asset={tagEditor} busy={busy} close={() => setTagEditor(null)} save={saveTags}/>}
    {managingTags && <TagManager tags={allTags} initialTag={tag || alsoTag || (allTags.length === 1 ? allTags[0].name : '')}
      close={() => setManagingTags(false)} applied={tagChangeApplied} reload={loadTagCounts}/>}
  </main>
}
