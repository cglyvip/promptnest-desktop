import React, { useState } from 'react'
import {
  Pencil, Copy, Trash2, Ellipsis, History, Braces, ClipboardCopy, Folder, RotateCcw, Check,
  ChevronDown, Layers, Clapperboard, Sparkles, Files, CircleAlert, ArchiveRestore,
} from 'lucide-react'
import { variablesIn, fieldName, promptOutput, promptContent, interpolate, savePrompt, ROLES, getType } from './domain.mjs'
import { Favorite, IconButton, Highlight, TypeIcon, formatDate, Notice } from './ui.jsx'
import { VariableFields } from './editors.jsx'
import { api, errorText } from './bridge.mjs'
import { canRefine, CAMERA_NAMES, STAGES } from './shot.mjs'
import { shotTextFields } from './shot-schema.mjs'

function ShotSettings({ prompt }) {
  const shot = prompt.studio
  if (!shot) return null
  if (!canRefine(prompt)) return <p className="hint">镜头设定与正文或参数不一致，精修时将以当前文字新建草稿。</p>
  const fields = { title: '镜头名称', ...shotTextFields(shot), imageModel: '生图模型' }
  const summary = ['第 ' + shot.number + ' 段', STAGES[shot.stage], shot.ratio, shot.stage > 0 && CAMERA_NAMES[shot.camera]].filter(Boolean).join(' · ')
  return <details className="shot-settings">
    <summary><Clapperboard size={15}/><strong>镜头设定</strong><span>{summary}</span><ChevronDown size={15}/></summary>
    <div className="settings-body">
      <p className="hint">点「精修」可逐项修改。换电脑后请重新选择参考帧。</p>
      <dl>{Object.entries(fields).map(([key, label]) => shot[key]?.trim() &&
        <div key={key}><dt>{label}</dt><dd><Highlight text={shot[key]}/></dd></div>)}</dl>
    </div>
  </details>
}

function Template({ prompt, types, copy }) {
  const type = getType(types, prompt.typeId)
  const fields = Object.keys(prompt.fields).filter(key => prompt.fields[key].trim())
  const text = promptOutput(prompt, type, {})
  return <>
    <ShotSettings prompt={prompt}/>
    <div className="group-head">
      <h3>{prompt.format === 'chat' ? '对话消息' : '提示词正文'}</h3>
      <button className="link" onClick={() => copy(text, '已复制原文')}><Copy size={14}/>复制原文</button>
    </div>
    {prompt.format === 'chat' ? prompt.messages.map((message, index) =>
      <div className="prompt-block" key={index}><div className="role">{ROLES[message.role]}</div><Highlight text={message.content}/></div>)
      : <div className="prompt-block"><Highlight text={text}/></div>}
    {fields.length > 0 && <>
      <div className="group-head"><h3>{['image', 'video', 'audio'].includes(type.id) ? '生成参数' : '专用字段'}</h3></div>
      <div className="specs">{fields.map(key => {
        const label = fieldName(prompt, key, types)
        return <div className="spec" key={key}>
          <span>{label}</span><div><Highlight text={prompt.fields[key]}/></div>
          <IconButton label={'复制' + label} onClick={() => copy(prompt.fields[key], '已复制' + label)}><Copy size={14}/></IconButton>
        </div>
      })}</div>
    </>}
  </>
}

function Versions({ prompt, types, save, notify }) {
  const [selected, setSelected] = useState('')
  const [linking, setLinking] = useState(null)
  const [assets, setAssets] = useState([])
  const [linkError, setLinkError] = useState('')
  async function beginLink(item) {
    const content = item.content
    const body = content.format === 'chat' ? content.messages.map(message => message.content).join('\n\n') : content.content
    try {
      setLinkError('')
      setAssets(await api.assets.list({}))
      setLinking({ item, prompt: { promptId: prompt.id, versionId: item.id, title: content.title, model: content.model, body } })
    } catch (error) { notify(errorText(error), true) }
  }
  async function link(asset) {
    try {
      await api.assets.update(asset.id, { source: { type: 'prompt', id: prompt.id, versionId: linking.item.id }, prompt: linking.prompt })
      setLinking(null)
      notify('已将提示词版本关联到素材')
    } catch (error) { setLinkError(errorText(error)) }
  }
  if (!prompt.history.length) return <div className="blank"><History size={28}/><strong>暂无历史版本</strong><span>保存编辑后，可以在这里查看和恢复之前的内容。</span></div>
  return <div className="versions">{prompt.history.map(item => {
    const type = getType(types, item.content.typeId)
    return <article key={item.id}>
      <button className="version-head" onClick={() => setSelected(item.id === selected ? '' : item.id)}>
        <span><strong>{item.content.title}</strong><small>{formatDate(item.at, true)} · {type.name}</small></span>
        <ChevronDown size={17} className={item.id === selected ? 'rotate' : ''}/>
      </button>
      {selected === item.id && <div className="version-body">
        <div className="muted">{[item.content.model, item.content.description, ...item.content.tags].filter(Boolean).join(' · ')}</div>
        <ShotSettings prompt={item.content}/>
        <div className="prompt-block"><Highlight text={promptOutput(item.content, type, {}, true)}/></div>
        {Object.entries(item.content.variables).map(([key, value]) => <div key={key}>{key}　{value}</div>)}
        <div className="buttons">
          <button className="btn" onClick={() => save(item.content, '已恢复历史版本')}><RotateCcw size={15}/>恢复此版本</button>
          {api.assets && <button className="btn" onClick={() => beginLink(item)}><Files size={15}/>关联到素材</button>}</div>
      </div>}
    </article>
  })}
    {linking && <div className="asset-linker"><strong>选择要关联的作品 · {linking.item.content.title}</strong>
      {!assets.length && <p className="hint">素材库为空。请先到「创作素材」添加图片或视频。</p>}
      <div className="asset-linker-list">{assets.map(asset => <button key={asset.id} className="btn small" onClick={() => link(asset)}>
        {asset.name}</button>)}</div>
      <Notice error={linkError}/><button className="link" onClick={() => setLinking(null)}>取消关联</button></div>}
  </div>
}

export function Detail({ prompt, types, usage, edit, duplicate, toggle, mutate, notify, chooseTag, select, original, viewOriginal, openStudio, generate }) {
  const type = getType(types, prompt.typeId)
  const names = variablesIn(prompt)
  const [tab, setTab] = useState('template')
  const [input, setInput] = useState({})
  const media = ['image', 'video'].includes(prompt.typeId)
  const studioPrompt = media && (prompt.studio || prompt.tags.includes('影像工作台'))
  const [includeFields, setIncludeFields] = useState(!studioPrompt)
  const [more, setMore] = useState(false)
  const values = { ...prompt.variables, ...input }
  const activeValues = Object.fromEntries(Object.entries(values).filter(([key]) => names.includes(key)))
  const missing = variablesIn(prompt, false).filter(key => !Object.hasOwn(values, key) || !values[key].trim())
  const result = promptOutput(prompt, type, values, includeFields)
  function runModel() {
    const kind = media ? prompt.typeId : 'text'
    const messages = kind === 'text' && prompt.format === 'chat' ?
      prompt.messages.map(m => ({ role: m.role, content: interpolate(m.content, values) })) : null
    if (messages && includeFields) {
      const extra = result.slice(promptOutput(prompt, type, values).length).trim()
      if (extra) messages.push({ role: 'user', content: extra })
    }
    generate({ kind, title: prompt.title, prompt: result, messages, source: '提示词 ' + prompt.id + ' · ' + prompt.updatedAt,
      ratio: prompt.studio?.ratio, seconds: prompt.studio?.duration })
  }
  const tabs = [['template', '模板内容'], ['fill', '填写变量', names.length], ['versions', '版本历史', prompt.history.length]]
  async function copy(text, message) {
    try {
      await api.copy(text)
    } catch (error) {
      notify('复制失败，' + errorText(error), true)
      return
    }
    try {
      await api.change({ action: 'use', id: prompt.id })
      notify(message)
    } catch (error) { notify('已复制，使用记录保存失败。' + errorText(error), true) }
  }
  function copyResult() {
    if (missing.length && tab !== 'fill') {
      setTab('fill')
      notify('还有 ' + missing.length + ' 个变量待填写，可保留占位符复制。')
      return
    }
    copy(result, missing.length ? '已复制，保留未填变量' : '已复制提示词')
  }
  async function save(content, message) {
    try {
      const doc = savePrompt(prompt, content)
      const response = await api.change({ action: 'put', doc, previous: prompt, allowCopy: true })
      setInput({})
      setTab('template')
      select(response.id)
      notify(response.stale ? '原记录已更新，已将修改保存为冲突副本。' : message)
    } catch (error) { notify(errorText(error), true) }
  }
  const hasFields = Object.values(prompt.fields).some(Boolean)
  return <section className="detail" aria-label="提示词详情">
    <div className="detail-scroll" key={tab}>
      <div className="detail-top">
        <div className={'type-label tone ' + type.tone}><TypeIcon type={type} size={15}/>{type.name}</div>
        {!prompt.deletedAt && <div className="buttons compact">
          {media && <button className="link refine" title={canRefine(prompt) ? '在影像工作台逐项精修镜头设定' : '在影像工作台打开当前内容'}
            onClick={() => openStudio(prompt, values)}><Clapperboard size={15}/>精修</button>}
          <Favorite prompt={prompt} toggle={toggle}/>
          <button className="btn small" onClick={() => edit(prompt)}><Pencil size={14}/>编辑</button>
          <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setMore(false) }}
            onKeyDown={e => { if (e.key === 'Escape') setMore(false) }}>
            <IconButton label="更多操作" onClick={() => setMore(!more)} aria-expanded={more}><Ellipsis size={20}/></IconButton>
            {more && <div className="popover">
              <button onClick={() => { setMore(false); duplicate(prompt) }}><Files size={16}/>创建副本</button>
              <button className="warn" onClick={() => { setMore(false); mutate(prompt, { deletedAt: new Date().toISOString() }, '已移入回收站') }}><Trash2 size={16}/>移入回收站</button>
            </div>}
          </div>
        </div>}
      </div>
      <div className="ai-prompt-head"><h1>{prompt.title}</h1>
        {api.ai && !prompt.deletedAt && <button className="btn small ai-trigger" onClick={runModel}><Sparkles size={15}/>运行提示词</button>}
      </div>
      {prompt.description && <p className="description">{prompt.description}</p>}
      <div className="metadata">
        {prompt.model && <span className="model"><Layers size={14}/>{prompt.model}</span>}
        {prompt.folder && <span><Folder size={14}/>{prompt.folder}</span>}
        {prompt.tags.map(tag => <button className="tag" key={tag} onClick={() => chooseTag(tag)}>#{tag}</button>)}
      </div>
      {prompt.conflictOf && <div className="conflict"><CircleAlert size={16}/>冲突副本
        {original && <button className="link" onClick={viewOriginal}>查看原记录</button>}
        {!prompt.deletedAt && <button className="link" onClick={() => mutate(prompt, { conflictOf: null }, '已保留为独立记录')}>保留为独立记录</button>}</div>}
      {!prompt.deletedAt && <div className="tabs">
        {tabs.map(([key, label, count]) => <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{label}
          {count > 0 && <span>{count}</span>}</button>)}
      </div>}
      <div className="tab-content">
        {(prompt.deletedAt || tab === 'template') && <Template prompt={prompt} types={types} copy={copy}/>}
        {!prompt.deletedAt && tab === 'fill' && <>
          {names.length > 0 ? <>
            {canRefine(prompt) && <p className="hint">填入变量后点「精修」会生成独立草稿，原模板保持不变。</p>}
            <div className="group-head"><h3>变量值</h3>
              <button className="link" onClick={() => setInput({})}><RotateCcw size={14}/>重置</button></div>
            <VariableFields names={names} values={values} set={next => setInput({ ...input, ...next })}/>
            <div className="buttons end"><button className="link" onClick={() => save({ ...promptContent(prompt), variables: activeValues }, '已保存变量默认值')}><Check size={15}/>保存为默认值</button></div>
          </> : <p className="hint">在编辑时使用 {'{{变量名}}'}，就可以在这里填入不同的值。</p>}
          <div className="group-head"><h3 className="inline"><Sparkles size={15}/>实时预览</h3>
            {hasFields && <label className="check"><input type="checkbox" checked={includeFields} onChange={e => setIncludeFields(e.target.checked)}/>包含专用字段</label>}
          </div>
          <div className="prompt-block preview"><Highlight text={result}/></div>
        </>}
        {!prompt.deletedAt && tab === 'versions' && <Versions prompt={prompt} types={types} save={save} notify={notify}/>}
      </div>
    </div>
    <div className="detail-foot">
      <div className="usage" title={'更新于 ' + formatDate(prompt.updatedAt, true)}>
        <span>{prompt.deletedAt ? '已移入回收站' : '已复制 ' + (usage?.count ?? 0) + ' 次'}</span>
        {usage && !prompt.deletedAt && <small>最近 {formatDate(usage.at)}</small>}
      </div>
      {prompt.deletedAt ? <button className="btn primary" onClick={() => mutate(prompt, { deletedAt: null }, '已从回收站恢复', true)}>
        <ArchiveRestore size={16}/>恢复提示词</button> : <div className="buttons">
        {tab !== 'fill' && names.length > 0 && <button className="btn" onClick={() => setTab('fill')}><Braces size={16}/>填写变量</button>}
        <button className="btn primary" onClick={copyResult} title={includeFields ? '复制填入变量后的正文和专用字段' : '复制填入变量后的正文'}>
          <ClipboardCopy size={16}/>{missing.length > 0 && tab === 'fill' ? '保留占位符复制' : '复制提示词'}</button>
      </div>}
    </div>
  </section>
}
