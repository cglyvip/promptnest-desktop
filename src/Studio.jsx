import React, { useState, useRef } from 'react'
import {
  ArrowRight, ArrowLeft, Check, ClipboardCheck, Copy, Plus, Trash2, CircleAlert, Save,
  ChevronDown, ImageIcon, Film, Clapperboard, Calculator, Pencil, Sparkles, History,
} from 'lucide-react'
import { errorText, api } from './bridge.mjs'
import { Modal, Notice, IconButton } from './ui.jsx'
import { Frames, removeUnused } from './frames.jsx'
import { Generation } from './Generation.jsx'
import { readFrame } from './frames.jsx'
import { inspectAssetFile } from './asset-client.mjs'
import {
  makeShot, nextShot, compose, estimate, inspectShot, toLibrary, fromLibrary, matchingDraft,
  archiveRef, archiveChanged, STAGES, CAMERA_NAMES, RATIOS, PRESETS,
} from './shot.mjs'
import './studio.css'

const storageKey = 'promptnest-studio-v1'
const stageIcons = [ImageIcon, Clapperboard, Film]

function draftLabels(shots) {
  const names = shots.map(entry => (entry.title || '未命名镜头') + ' · 第 ' + entry.number + ' 段')
  const counts = new Map()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  const duplicates = new Set(names.filter(name => counts.get(name) > 1))
  return names.map((name, index) => {
    if (!duplicates.has(name)) return name
    const item = shots[index]
    const n = counts.get(name)
    counts.set(name, n - 1)
    return name + ' · 草稿 ' + n + ' · ' + STAGES[item.stage] + (item.first || item.last ? ' · 有参考帧' : '')
  })
}

function initialize(source) {
  try {
    const stored = localStorage.getItem(storageKey)
    const state = stored ? JSON.parse(stored) : { shots: [], active: null }
    if (source || !state.shots.length) {
      const shot = source?.start ?? (source ? fromLibrary(source.prompt, source.values) : makeShot())
      const existing = source?.start ? state.shots.find(s => s.id === shot.id) : source && matchingDraft(state.shots, shot, source.prompt)
      if (!existing) state.shots.unshift(shot)
      state.active = existing?.id ?? shot.id
      localStorage.setItem(storageKey, JSON.stringify(state))
    }
    if (!state.shots.find(shot => shot.id === state.active)) throw new Error('无法确定当前镜头。')
    return state
  } catch (error) { return { error: '无法读取工作台草稿。' + errorText(error) } }
}

function Field({ label, value, set, placeholder, rows, maxLength = 2500, ...props }) {
  const Control = rows ? 'textarea' : 'input'
  return <label className="field">{label}<Control aria-label={label} value={value} rows={rows} placeholder={placeholder}
    maxLength={maxLength} onChange={e => set(e.target.value)} {...props}/></label>
}

function Group({ label, children, initial = false, hint }) {
  return <details className="fold" open={initial}>
    <summary><strong>{label}</strong>{hint && <small>{hint}</small>}<ChevronDown size={16}/></summary>
    <div className="fold-content">{children}</div>
  </details>
}

function newTemplateLabel(key) {
  return { portrait: '人像微动作', product: '产品展示', landscape: '自然风景', blank: '空白镜头' }[key]
}

function TemplateDialog({ add, close }) {
  return <Modal title="新建镜头" onClose={close}>
    <div className="template-grid">
      {Object.keys(PRESETS).map(key => <button key={key} onClick={() => add(makeShot(key))}>
        <strong>{newTemplateLabel(key)}</strong>
        <small>{PRESETS[key].title === '新镜头' ? '从自己的画面开始' : PRESETS[key].title}</small>
      </button>)}
    </div>
    <p className="hint">会新建一份本机草稿，原镜头仍可从顶部列表打开。</p>
  </Modal>
}

function Budget({ shot, patch }) {
  const { total, exceeded } = estimate(shot)
  const entries = [['firstPrice', '每张图用量'], ['images', '计划张数'], ['clipPrice', '每段视频用量'], ['clips', '计划段数']]
  return <details className="budget">
    <summary><Calculator size={16}/>额度试算<span className={exceeded ? 'warn' : ''}>{total === null ? '填单价与数量' : '预计 ' + total + (exceeded ? ' · 超预算' : '')}</span><ChevronDown size={15}/></summary>
    <div className="two-col">
      {entries.map(([key, label]) => <Field key={key} label={label} type="number" value={shot[key]} min="0" step={key.endsWith('Price') ? 'any' : 1}
        set={value => patch({ [key]: value })} placeholder="按平台填写"/>)}
      <Field label="本次额度上限" type="number" value={shot.cap} min="0" step="any" set={cap => patch({ cap })} placeholder="选填"/>
      <div className="hint">统一使用同一平台的计费单位。已有素材填 0 张，只计算这次计划。</div>
    </div>
  </details>
}

function Composer({ shot, patch, notify }) {
  const video = shot.stage > 0
  function field(key, label, placeholder, rows, maxLength) {
    return <Field {...{ label, placeholder, rows, maxLength }} value={shot[key]} set={value => patch({ [key]: value })}/>
  }
  const aspect = <label className="field">画幅比例<select aria-label="画幅比例" value={shot.ratio} onChange={e => patch({ ratio: e.target.value })}>
    {RATIOS.map(ratio => <option key={ratio}>{ratio}</option>)}</select></label>
  const anchor = <>
    {field('subject', '主体与外观', '几人或几件物品、面部特征、服装、材质和颜色', 3, 30000)}
    {!video && field('locks', '全程保持一致', '哪些细节不能变？例如左肩背带、耳饰和发型', 2)}
    {field('scene', '场景与空间关系', '前景、中景、背景和物体所在位置', 2)}
    {field('layout', '构图与留白', '景别、视线、画面占比、动作空间', 2)}
    {field('light', '光向与色温', '主光从哪一侧来？轮廓光和阴影如何分布？', 2)}
    {field('look', '镜头与质感', '视角、景深、焦点、表面细节', 2)}
  </>
  const start = field('start', '首帧状态', '主体位于何处，面向哪里，姿态与表情是什么？', 2)
  return <div className="compose-fields">
    {video && <>
      <div className="group-head"><h3>{shot.stage === 1 ? '确认起始画面' : '对照首尾帧'}</h3><small>本机保存 · 生成时可选发送</small></div>
      <Frames shot={shot} patch={patch} notify={notify}/>
      {shot.stage === 2 && <p className="hint">首帧用上一段成片最后一张清晰画面，尾帧用本段目标图。还没有尾帧时，可在右侧切换到「目标尾帧生图词」。</p>}
    </>}
    <div className="two-col">
      {aspect}
      {video ? <Field label="时长（秒）" value={shot.duration} type="number" min="1" max="120" step="0.5"
        set={duration => patch({ duration })}/> : field('imageModel', '生图模型', '可选，仅作记录', null, 140)}
    </div>
    {video ? <>
      {shot.stage === 2 && field('incoming', '与上一段的衔接', '上一段的结束动作、移动方向、速度与机位', 2)}
      {start}
      {field('action', '主要动作', '写清谁在动、向哪动、幅度和速度。尽量一次只写一个动作', 3, 30000)}
      {field('end', '结束状态', '动作停在哪里？描述尾帧视线、主体占比和位置', 2)}
      <div className="two-col">
        <label className="field">运镜方式<select aria-label="运镜方式" value={shot.camera} onChange={event => patch({ camera: event.target.value })}>
          {Object.entries(CAMERA_NAMES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select></label>
        {field('videoModel', '视频模型', '可选，仅作记录', null, 140)}
      </div>
      {shot.camera === 'custom' && field('customCamera', '自定义运镜', '写清相机移动方向、幅度和对焦点', 2)}
      {field('ambient', '环境微动', '例如发梢轻摆，背景灯光保持稳定', 2)}
      {field('locks', '全程保持一致', '主体身份、服装、物体轮廓及不能改变的细节', 2)}
      <Group label="首帧与目标图设定" hint="沿用生图参数">
        {anchor}
        {field('imageModel', '生图模型', '可选，仅作记录', null, 140)}
        {field('negative', '生图负面提示词', '用于首帧和目标尾帧生图', 3, 10000)}
      </Group>
    </> : <>
      {anchor}
      {start}
    </>}
    {field(video ? 'videoNegative' : 'negative', '负面提示词', '仅写需要避免的内容，支持负面提示词的工具可单独粘贴', 3, 10000)}
    <Group label="试生成记录" hint="仅作备注">
      {field('notes', '本次结果和下一步', '例如手部正常，头转动过多，下次只把角度从 20 度改成 10 度。', 3, 1000)}
    </Group>
  </div>
}

function Preview({ shot, patch, prompts, notify, jump, add, nextNumber }) {
  const [generation, openGeneration] = useState(null)
  const [target, setTarget] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [assetBusy, setAssetBusy] = useState(false)
  const output = compose(shot)
  const positive = target ? output.target : output.positive
  const negative = target ? shot.negative : output.negative
  const { errors, notes } = inspectShot(shot, target ? 'target' : 'positive')
  const video = shot.stage > 0
  const next = shot.stage === 0 ? '进入图生视频' : '接下一段'
  const archive = shot.archived[shot.stage]
  const previous = prompts.find(p => p.id === archive?.id && !p.deletedAt)
  const keepSettings = shot.keepSettings ?? true
  const changed = archive && archiveChanged(archive, previous)
  const updating = previous && !changed
  const summary = [shot.ratio, video && !target ? shot.duration + ' 秒' : '', video && !target ? CAMERA_NAMES[shot.camera] : '', positive.length + ' 字'].filter(Boolean).join('  ·  ')
  function generate(kind, history = false) {
    const content = positive + (negative.trim() ? '\n\n避免出现：' + negative.trim() : '')
    openGeneration({ kind, history, title: shot.title + ' · 第 ' + shot.number + ' 段',
      source: '镜头 ' + shot.id + ' · ' + STAGES[shot.stage], ratio: shot.ratio, seconds: shot.duration,
      first: video ? shot.first : null, last: shot.stage === 2 && !target ? shot.last : null,
      prompt: kind === 'text' ? '请精修下列' + (video && !target ? '视频' : '生图') + '提示词。保留主体、构图、约束与时序，只输出可直接提交的提示词。\n\n' + content : content,
      notices: [...errors, ...notes] })
  }
  function applyFrame(key, frame, job) {
    if (key === 'next') add({ ...nextShot(shot, nextNumber), first: frame, plannedFirst: null })
    else {
      patch({ [key]: frame, stage: key === 'last' || shot.stage === 2 ? 2 : 1, imageModel: job.model.slice(0, 140) })
      setTarget(false)
    }
  }
  async function copy(text, label) {
    if (busy) return
    setBusy(true)
    try {
      await api.copy(text)
      notify('已复制' + label)
      setConfirm(null)
    } catch (error) { notify(errorText(error), true) }
    finally { setBusy(false) }
  }
  function requestCopy() {
    const label = target ? '尾帧生图词' : '正向提示词'
    if (errors.length || notes.length) setConfirm({ text: positive, label })
    else copy(positive, label)
  }
  async function save(asCopy = false) {
    if (saving) return
    setSaving(true)
    try {
      const base = updating && !asCopy ? previous : null
      const doc = toLibrary(shot, base, keepSettings)
      const result = await api.change({ action: 'put', previous: base, doc, allowCopy: true })
      const ref = { ...archiveRef(doc), id: result.id, at: result.updatedAt }
      patch({ archived: { ...shot.archived, [shot.stage]: ref } })
      notify(changed || result.stale ? '原记录已变化，本次另存了一份。' : doc === base ? '已是最新版本' :
        doc.folder ? '已存入「' + doc.folder + '」文件夹' : '已存入提示词库')
    } catch (error) { notify(errorText(error), true) }
    finally { setSaving(false) }
  }
  async function saveFrameAsset(frame) {
    if (!frame || assetBusy) return
    setAssetBusy(true)
    try {
      const blob = await readFrame(frame)
      const file = new File([blob], frame.name || '参考帧.png', { type: 'image/png' })
      const media = await inspectAssetFile(file)
      const result = await api.assets.add({ name: (shot.title || '镜头') + ' · 第 ' + shot.number + ' 段.png', original: media.original,
        thumb: media.thumb, width: media.width, height: media.height, signature: media.signature, mime: media.mime,
        origin: frame.origin || '影像工作台参考帧', source: archive ? { type: 'prompt', id: archive.id, versionId: 'current' } : null,
        prompt: { promptId: archive?.id || 'shot-' + shot.id, versionId: 'current', title: shot.title || '新镜头', model: shot.stage ? shot.videoModel : shot.imageModel, body: positive } })
      notify(result.duplicate ? '素材库已有相同参考帧' : '参考帧已保存到创作素材')
    } catch (error) { notify(errorText(error), true) }
    finally { setAssetBusy(false) }
  }
  function advance() {
    if (!video) patch({ stage: 1 })
    else add(nextShot(shot, nextNumber))
  }
  const checklist = <div className="checklist">
    {errors.map(message => <div key={message} className="warn"><CircleAlert size={15}/>{message}</div>)}
    {notes.map(message => <div key={message}><CircleAlert size={15}/>{message}</div>)}
  </div>
  return <div className="result-column">
    <div className="result-scroll">
      {shot.stage === 2 && <div className="segmented output-tabs">
        <button className={!target ? 'active' : ''} onClick={() => setTarget(false)}>续拍视频词</button>
        <button className={target ? 'active' : ''} onClick={() => setTarget(true)}>目标尾帧生图词</button>
      </div>}
      <div className="group-head">
        <h3 className="inline"><Pencil size={15}/>{target ? '尾帧生图提示词' : '正向提示词'}</h3>
        <small className="prompt-stats">{summary}</small>
      </div>
      {api.ai && <div className="ai-tools">
        <button className="link" onClick={() => generate('text')}><Sparkles size={15}/>文本精修</button>
        <button className="link" onClick={() => generate('text', true)}><History size={15}/>生成记录</button>
        <button className="btn small ai-trigger" onClick={() => generate(video && !target ? 'video' : 'image')}>
          {video && !target ? <Film size={15}/> : <ImageIcon size={15}/>}{video && !target ? '生成视频' : target ? '生成尾帧' : '生成图片'}</button>
      </div>}
      <div className="composed">{positive}</div>
      <div className="group-head"><h3>负面提示词</h3>
        <button className="link" disabled={!negative.trim() || busy} onClick={() => copy(negative, '负面提示词')}><Copy size={14}/>复制负面</button>
      </div>
      <p className="negative">{negative || '可按生成工具的需要填写。'}</p>
      <div className={'review' + (errors.length || notes.length ? ' needs-review' : '')}>
        <div className="group-head"><strong className="inline"><ClipboardCheck size={16}/>生成前检查</strong>
          <small>{errors.length + notes.length ? (errors.length + notes.length) + ' 项需核对' : '本地规则未发现冲突'}</small></div>
        {checklist}
        <p>{target ? '用首帧做参考，只改结束姿态。确认新图后再放进尾帧位。' : video ?
          '对照原图检查方向、主体大小和光线。先试一段，确认动作后再续拍。' : '先出一张，放大检查人物五官、手部和边缘。确认后再做视频。'}</p>
      </div>
      <Budget shot={shot} patch={patch}/>
      {target ? <div className="archive-row">
        <button className="link" onClick={() => setTarget(false)}>返回续拍视频词</button>
      </div> : <div className="archive-box">
        <label className="check"><input type="checkbox" checked={keepSettings} disabled={saving}
          onChange={e => patch({ keepSettings: e.target.checked })}/>保留镜头设定</label>
        <p className="studio-hint">{keepSettings
          ? (video ? '本段动作、运镜和生图设定' : '本阶段的生图设定') + '随库同步，换台电脑也能逐项精修。'
          : '仅保存成品文字、生成参数和备注。历史版本中的镜头设定仍会保留。'}参考帧和额度不随库同步。</p>
        {changed && <p className="studio-hint warn">{previous ? '资料库已有更新' : '原记录已移出资料库'}，保存时会另建记录。</p>}
        {api.assets && (shot.first || shot.last) && <button className="link" disabled={assetBusy} onClick={() => saveFrameAsset(shot.first || shot.last)}>
          {assetBusy ? '正在保存参考帧…' : '保存参考帧到创作素材'}</button>}
        <div className="archive-row">
          <button className="link" disabled={saving} onClick={() => save()}><Save size={15}/>{changed ? '另存为新记录' : updating ? '更新到提示词库' : '存入提示词库'}</button>
          {updating && <button className="link" disabled={saving} onClick={() => save(true)}>另存为新记录</button>}
          {previous && <button className="link" onClick={() => jump(previous.id)}>查看已存版本<ArrowRight size={14}/></button>}
        </div>
      </div>}
    </div>
    <div className="studio-actions">
      <button className="btn" onClick={advance}>{next}<ArrowRight size={15}/></button>
      <button className="btn primary" disabled={busy} onClick={requestCopy}><Copy size={15}/>{target ? '复制尾帧生图词' : '复制正向提示词'}</button>
    </div>
    {generation && <Generation seed={generation} studio={{ first: !!shot.first, last: !!shot.last }}
      notify={notify} applyFrame={applyFrame} close={() => openGeneration(null)}/>}
    {confirm && <Modal title="复制前请核对" onClose={() => setConfirm(null)}
      footer={<><button className="btn" onClick={() => setConfirm(null)}>返回调整</button>
        <button className="btn primary" onClick={() => copy(confirm.text, confirm.label)} disabled={busy}>仍然复制</button></>}>
      {checklist}<p className="hint">复制只写入剪贴板。实际上传的参考帧和平台参数需要你在生成工具中确认。</p>
    </Modal>}
  </div>
}

export function Studio({ source, prompts, notify, jump }) {
  const [state, setState] = useState(() => initialize(source))
  const live = useRef(state)
  const [dialog, setDialog] = useState('')
  const [storageError, setStorageError] = useState('')
  const shot = state.shots?.find(s => s.id === state.active)
  if (!shot) return <div className="blank"><Notice error={state.error}/><button className="btn" onClick={() => jump()}>返回资料库</button></div>
  function commit(next, removed = []) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      live.current = next
      setState(next)
      setStorageError('')
      if (removed.length) removeUnused(next.shots, removed).catch(error => notify('旧图片清理失败，' + errorText(error), true))
    } catch (error) { setStorageError('草稿写入失败。' + errorText(error)) }
  }
  function patch(fields) {
    const current = live.current
    const before = current.shots.find(entry => entry.id === shot.id)
    if (!before) return
    if ('first' in fields) fields = { ...fields, plannedFirst: null }
    if (('action' in fields && fields.action !== before.action) || ('end' in fields && fields.end !== before.end) || 'subject' in fields) {
      fields = { ...fields, nextAction: '', nextEnd: '' }
    }
    const removed = ['first', 'last'].filter(key => key in fields).map(key => before[key]?.hash)
    const shots = current.shots.map(entry => entry.id === shot.id ? { ...entry, ...fields } : entry)
    commit({ ...current, shots }, removed)
  }
  function add(newShot) {
    setDialog('')
    commit({ shots: [newShot, ...live.current.shots], active: newShot.id })
  }
  function discard() {
    const remaining = state.shots.filter(item => item.id !== shot.id)
    if (!remaining.length) remaining.push(makeShot('blank'))
    commit({ active: remaining[0].id, shots: remaining }, [shot.first?.hash, shot.last?.hash])
    setDialog('')
  }
  const nextNumber = Math.max(...state.shots.filter(item => item.series === shot.series).map(item => item.number)) + 1
  const labels = draftLabels(state.shots)
  const key = shot.id + ':' + shot.stage
  return <main className="studio">
    <header className="studio-header">
      <div className="inline"><IconButton label="返回资料库" onClick={() => jump()}><ArrowLeft size={18}/></IconButton><h2>影像工作台</h2></div>
      <select aria-label="切换镜头草稿" value={shot.id} onChange={e => commit({ ...state, active: e.target.value })}>
        {state.shots.map((entry, index) => <option key={entry.id} value={entry.id}>{labels[index]}</option>)}
      </select>
      <IconButton label="删除本机草稿" onClick={() => setDialog('delete')}><Trash2 size={16}/></IconButton>
      <button className="btn" onClick={() => setDialog('new')}><Plus size={16}/>新建镜头</button>
    </header>
    {storageError && <Notice error={storageError}/>}
    <div className="stages">{STAGES.map((label, index) => {
      const Icon = stageIcons[index]
      return <button key={label} aria-pressed={shot.stage === index} className={shot.stage === index ? 'active' : ''} onClick={() => patch({ stage: index })}>
        <Icon size={17}/>{label}</button>
    })}</div>
    <div className="studio-body">
      <div className="studio-editor" key={key}>
        <div className="shot-title">
          <input aria-label="镜头名称" maxLength={90} value={shot.title} placeholder="镜头名称" onChange={e => patch({ title: e.target.value })}/>
          <small className="inline"><Check size={14}/>{storageError ? '保存失败' : shot.archived[shot.stage] ? '已关联资料库' : '本机草稿'}</small>
        </div>
        <Composer shot={shot} patch={patch} notify={notify}/>
      </div>
      <Preview key={'result:' + key} {...{ shot, patch, prompts, notify, jump, add, nextNumber }}/>
    </div>
    {dialog === 'new' && <TemplateDialog add={add} close={() => setDialog('')}/>}
    {dialog === 'delete' && <Modal title="删除本机草稿" onClose={() => setDialog('')}
      footer={<><button className="btn" onClick={() => setDialog('')}>取消</button><button className="btn danger" onClick={discard}>删除草稿</button></>}>
      <p>删除「{shot.title} · 第 {shot.number} 段」及其独占的参考帧？已存入提示词库的内容仍可使用。此操作无法撤销。</p>
    </Modal>}
  </main>
}
