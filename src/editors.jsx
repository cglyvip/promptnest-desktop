import React, { useState } from 'react'
import { Plus, Minus, Check, X, CircleAlert } from 'lucide-react'
import { blankContent, fieldName, promptContent, getType, newId, ROLES, savePrompt, saveType, variablesIn, VALID_TONES } from './domain.mjs'
import { VARIABLE_KINDS, VARIABLE_KIND_LABELS, choiceOptions, normalizeDefinitions, rawOptions, variableProblems } from './variable-rules.mjs'
import { api, errorText } from './bridge.mjs'
import { IconButton, Modal, FormFooter } from './ui.jsx'
import { canRefine } from './shot.mjs'

const colorNames = ['紫色', '玫红', '蓝色', '琥珀', '绿色', '橙色', '灰色']

function useForm(onClose, onSaved, build, previous) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [dirty, setDirty] = useState(false)
  function close() {
    if (busy) return
    if (dirty) setDiscard(true)
    else onClose()
  }
  async function submit() {
    if (busy) return
    setBusy(true)
    try {
      const doc = build()
      const result = await api.change({ action: 'put', previous, doc, allowCopy: true })
      onSaved(result.id, result.stale)
    } catch (cause) {
      setError(errorText(cause))
      setBusy(false)
    }
  }
  const footer = discard ? <>
    <div className="inline warn"><CircleAlert size={16}/>要放弃尚未保存的修改吗？</div>
    <div className="buttons end"><button className="btn" onClick={() => setDiscard(false)}>继续编辑</button>
      <button className="btn danger" onClick={onClose}>放弃修改</button></div>
  </> : <FormFooter busy={busy} error={error} onClose={close} onSave={submit}/>
  return { close, submit, footer, changed() { setDirty(true); setDiscard(false); setError('') } }
}

export function TypeEditor({ previous, types, onClose, onSaved }) {
  const [draft, setDraft] = useState(previous ?? { name: '', tone: 'violet', fields: [] })
  function build() {
    if (types.some(type => type.id !== previous?.id && type.name.toLowerCase() === draft.name.trim().toLowerCase())) {
      throw new Error('此类型名称已存在。')
    }
    const next = saveType(previous, draft)
    return previous?.conflictOf ? { ...next, conflictOf: null } : next
  }
  const form = useForm(onClose, onSaved, build, previous)
  function patch(next) {
    setDraft({ ...draft, ...next })
    form.changed()
  }
  function changeField(id, next) {
    patch({ fields: draft.fields.map(item => item.id === id ? { ...item, ...next } : item) })
  }
  return <Modal title={previous ? '编辑自定义类型' : '新建自定义类型'} onClose={form.close} onSave={form.submit} footer={form.footer}>
    <label className="field">类型名称<input data-focus value={draft.name} placeholder="例如  电商主图、绘本分镜、论文润色" maxLength={48} onChange={e => patch({ name: e.target.value })}/></label>
    <div className="field">标识颜色<div className="buttons">{VALID_TONES.map((tone, index) =>
      <button key={tone} aria-label={colorNames[index]} className={'swatch tone ' + tone} onClick={() => patch({ tone })}>
        {draft.tone === tone && <Check size={16}/>}</button>)}</div></div>
    <div className="group-head"><h3>专用字段</h3><span className="muted">{draft.fields.length} / 12</span></div>
    <p className="hint">每条提示词都包含标题、正文、适用模型、文件夹和标签。可在这里补充该类型特有的参数。</p>
    {draft.fields.map((entry, i) => <div className="field-row" key={entry.id}>
      <input aria-label={'字段名称 ' + (i + 1)} value={entry.label} maxLength={48} placeholder="字段名称，例如 色彩要求"
        onChange={event => changeField(entry.id, { label: event.target.value })}/>
      <select aria-label={'输入方式 ' + (i + 1)} value={entry.multiline ? 'multi' : 'single'} onChange={event => changeField(entry.id, { multiline: event.target.value === 'multi' })}>
        <option value="single">单行</option><option value="multi">多行</option>
      </select>
      <IconButton label="移除字段" onClick={() => patch({ fields: draft.fields.filter(item => item.id !== entry.id) })}><X size={16}/></IconButton>
    </div>)}
    <button className="btn dashed" disabled={draft.fields.length >= 12} onClick={() => patch({ fields: [...draft.fields, { id: newId(), label: '', multiline: false }] })}><Plus size={16}/>添加字段</button>
  </Modal>
}

function ChatEditor({ messages, set }) {
  function update(index, patch) {
    set(messages.map((message, i) => i === index ? { ...message, ...patch } : message))
  }
  return <div className="chat-editor">
    {messages.map((message, index) => <div className="chat-row" key={index}>
      <div className="group-head">
        <select aria-label={'角色 ' + (index + 1)} value={message.role} onChange={event => update(index, { role: event.target.value })}>
          {Object.entries(ROLES).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
        </select>
        {messages.length > 1 && <IconButton label="删除消息" onClick={() => set(messages.filter((_, i) => i !== index))}><Minus size={16}/></IconButton>}
      </div>
      <textarea value={message.content} rows={3} aria-label={'消息内容 ' + (index + 1)} maxLength={30000}
        placeholder="输入消息内容" onChange={event => update(index, { content: event.target.value })}/>
    </div>)}
    <button className="btn dashed" disabled={messages.length >= 16} onClick={() => set([...messages, { role: 'user', content: '' }])}><Plus size={16}/>追加消息</button>
  </div>
}

export function VariableFields({ names, values, set, definitions, problems = {} }) {
  return <div className="two-col variable-fields">
    {names.map(name => {
      const def = definitions?.[name]
      const value = Object.hasOwn(values, name) ? values[name] : ''
      const label = <>{name}{def?.required && <span className="required-mark">必填</span>}
        {def && <small className="variable-kind">{VARIABLE_KIND_LABELS[def.kind]}</small>}</>
      if (def?.kind === 'choice') return <label className="field" key={name}>{label}
        <select aria-label={name} value={value} onChange={event => set({ [name]: event.target.value })}>
          <option value="">请选择{name}</option>
          {choiceOptions(def).map(option => <option key={option} value={option}>{option}</option>)}
        </select>
        {problems[name] && <small className="warn">{problems[name]}</small>}
      </label>
      return <label className="field" key={name}>{label}
        <textarea aria-label={name} rows={2} maxLength={8000} placeholder={'填写' + name} value={value}
          inputMode={def?.kind === 'number' ? 'decimal' : undefined}
          onChange={event => set({ [name]: event.target.value })}/>
        {problems[name] && <small className="warn">{problems[name]}</small>}
      </label>
    })}
  </div>
}

function DefinitionRow({ name, def, change, remove }) {
  const options = rawOptions(def)
  const kind = def?.kind ?? 'text'
  return <div className="variable-def" data-variable={name}>
    <div className="variable-def-head"><strong>{name}</strong>
      <div className="segmented" role="group" aria-label={name + ' 的变量类型'}>
        {VARIABLE_KINDS.map(key => <button type="button" key={key} aria-pressed={kind === key} className={kind === key ? 'active' : ''}
          onClick={() => {
            if (key === kind) return
            change({ kind: key, ...(key === 'choice' ? { options: options.length ? options : [''], default: undefined } : { options: undefined }), ...(key === 'number' && def?.default !== undefined && Number.isNaN(Number(def.default)) ? { default: '' } : {}) })
          }}>{VARIABLE_KIND_LABELS[key]}</button>)}
      </div>
      <button type="button" className="link" onClick={remove}>不使用规则</button>
    </div>
    <div className="variable-def-body">
      <label className="check"><input type="checkbox" checked={Boolean(def?.required)} onChange={event => change({ required: event.target.checked })}/>必填</label>
      {kind === 'choice' ? <div className="variable-options">
        <span className="muted">选项</span>
        {options.map((option, index) => <div className="variable-option" key={index}>
          <input aria-label={name + ' 选项 ' + (index + 1)} value={option} maxLength={80} onChange={event => {
            const next = [...options]; next[index] = event.target.value; change({ options: next })
          }}/>
          <IconButton label={'移除' + name + ' 选项 ' + (index + 1)} onClick={() => change({ options: options.filter((_, i) => i !== index) })}><X size={14}/></IconButton>
        </div>)}
        <button type="button" className="btn small" disabled={options.length >= 20} onClick={() => change({ options: [...options, ''] })}><Plus size={14}/>添加选项</button>
        <label className="field">默认选项<select aria-label={name + ' 默认值'} value={def?.default ?? ''} onChange={event => change({ default: event.target.value || undefined })}>
          <option value="">不设置</option>{options.filter(Boolean).map(option => <option key={option} value={option}>{option}</option>)}
        </select></label>
      </div> : <label className="field">{kind === 'number' ? '默认数字' : '默认值'}
        <input aria-label={name + ' 默认值'} value={def?.default ?? ''} maxLength={kind === 'number' ? 32 : 8000}
          placeholder={kind === 'number' ? '例如 3' : '可留空'} onChange={event => change({ default: event.target.value || undefined })}/>
      </label>}
    </div>
    {variableProblems(name, def ?? { kind }).map(problem => <small className="warn" key={problem}>{problem}</small>)}
  </div>
}

function VariableDefinitions({ names, definitions, set }) {
  if (!names.length) return null
  return <div className="variable-definitions">
    <div className="group-head"><h3>变量规则</h3><small className="muted">可选 · {names.length} 个变量</small></div>
    <p className="hint">为变量设置文字、数字或选项类型，并标记必填。没有规则的变量按普通文字处理。</p>
    {names.map(name => <DefinitionRow key={name} name={name} def={definitions?.[name]} remove={() => set({ ...definitions, [name]: undefined })}
      change={next => set({ ...definitions, [name]: { ...(definitions?.[name] ?? { kind: 'text' }), ...next } })}/>)}
  </div>
}

export function PromptEditor({ previous, initial, types, typeId, folder, tag, folders, onClose, onSaved }) {
  const [draft, setDraft] = useState(() => initial ?? (previous ? promptContent(previous) : { ...blankContent(typeId), folder: folder ?? '', tags: tag ? [tag] : [] }))
  const [tags, setTags] = useState(draft.tags.join('，'))
  const type = getType(types, draft.typeId)
  const preserveShot = canRefine(draft)
  const variables = variablesIn(draft, preserveShot)
  const fieldList = [...type.fields]
  for (const key of Object.keys(draft.fields)) {
    if (!fieldList.some(entry => entry.id === key) && draft.fields[key]) {
      fieldList.push({ id: key, label: fieldName(draft, key, types), multiline: true, previous: true })
    }
  }
  function build() {
    if (!draft.title.trim()) throw new Error('请填写提示词标题。')
    if (draft.format === 'plain' && !draft.content.trim()) throw new Error('请填写提示词正文。')
    if (variables.length > 64) throw new Error('每条提示词最多可以使用 64 个变量。')
    const values = Object.entries(draft.variables).filter(([key, value]) => variables.includes(key) && value !== '')
    const definitions = normalizeDefinitions(draft.variableDefs, variables)
    for (const [name, def] of Object.entries(definitions ?? {})) {
      const problems = variableProblems(name, def)
      if (problems.length) throw new Error('变量「' + name + '」的规则有误：' + problems[0])
    }
    const selectedTags = [...new Set(tags.split(/[，,、\n]/).map(tag => tag.trim().replace(/^#/, '')).filter(Boolean))]
    if (selectedTags.length > 32 || selectedTags.some(tag => tag.length > 48)) throw new Error('最多填写 32 个标签，每个标签限 48 字。')
    const fields = Object.fromEntries(Object.entries(draft.fields).filter(([, value]) => value.trim()))
    const labels = fieldList.filter(entry => fields[entry.id] && (type.kind === 'type' || entry.previous))
    const fieldLabels = labels.length ? Object.fromEntries(labels.map(entry => [entry.id, entry.label])) : undefined
    return savePrompt(previous, {
      ...draft, title: draft.title.trim(), folder: draft.folder.trim(), model: draft.model.trim(),
      description: draft.description.trim(), tags: selectedTags, variables: Object.fromEntries(values),
      fields, fieldLabels, variableDefs: definitions, studio: preserveShot ? draft.studio : undefined,
      messages: draft.format === 'chat' ? draft.messages : [{ role: 'user', content: '' }],
      content: draft.format === 'plain' ? draft.content : '',
    })
  }
  const form = useForm(onClose, onSaved, build, previous)
  function patch(next) {
    form.changed()
    setDraft({ ...draft, ...next })
  }
  function switchFormat(format) {
    if (format === draft.format) return
    if (format === 'chat') {
      const existing = draft.messages.map(m => m.content).join('\n\n')
      const messages = draft.messages.length && existing === draft.content
        ? draft.messages : [{ role: 'user', content: draft.content }]
      patch({ format, messages })
    } else patch({ format, content: draft.messages.map(m => m.content).join('\n\n') })
  }
  return <Modal wide title={previous ? '编辑提示词' : '新建提示词'} onClose={form.close} onSave={form.submit} footer={form.footer}>
    {draft.studio && <div className={'note' + (preserveShot ? '' : ' warn')} role="status">{preserveShot
      ? '修改标题、简介、模型或分类会保留镜头设定。要调整正文和生成参数，建议回到详情点「精修」。'
      : '当前文字或类型已与镜头设定分离，保存后将按普通模板精修。' + (previous ? '原设定可从版本历史恢复。' : '')}</div>}
    <div className="two-col title-input">
      <label className="field">标题<input data-focus value={draft.title} maxLength={150} placeholder="给提示词取个名字" onChange={event => patch({ title: event.target.value })}/></label>
      <label className="field">提示词类型<select value={draft.typeId} onChange={event => patch({ typeId: event.target.value })}>
        {types.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
      </select></label>
    </div>
    <label className="field">简介<input value={draft.description} maxLength={1000} placeholder="描述用途或使用场景" onChange={event => patch({ description: event.target.value })}/></label>
    <div className="group-head"><h3>提示词正文</h3>
      <div className="segmented">{[['plain', '纯文本'], ['chat', '多轮对话']].map(([id, label]) =>
        <button type="button" key={id} className={draft.format === id ? 'active' : ''} onClick={() => switchFormat(id)}>{label}</button>)}</div>
    </div>
    {draft.format === 'plain' ? <textarea aria-label="提示词正文" rows={5} spellCheck={false} maxLength={30000} placeholder="输入提示词，使用 {{变量名}} 标记需要替换的部分" value={draft.content} onChange={e => patch({ content: e.target.value })}/>
      : <ChatEditor messages={draft.messages} set={messages => patch({ messages })}/>}
    <p className="hint">用 <b>{'{{变量名}}'}</b> 标记可替换的内容。正文和专用字段都支持变量。</p>
    {fieldList.length > 0 && <div className="two-col">
      {fieldList.map(entry => {
        const Input = entry.multiline ? 'textarea' : 'input'
        return <label key={entry.id} className={'field ' + (entry.multiline ? 'span' : '')}>{entry.label}{entry.previous ? '（来自原类型，清空可移除）' : ''}
          <Input aria-label={entry.label} rows={2} maxLength={30000} value={draft.fields[entry.id] ?? ''} onChange={e => patch({ fields: { ...draft.fields, [entry.id]: e.target.value } })}/>
        </label>
      })}
    </div>}
    <div className="two-col">
      <label className="field">适用模型<input value={draft.model} maxLength={140} placeholder="例如  FLUX、可灵、ChatGPT" onChange={e => patch({ model: e.target.value })}/></label>
      <label className="field">文件夹<input value={draft.folder} maxLength={100} list="folders" placeholder="选择或输入文件夹名" onChange={e => patch({ folder: e.target.value })}/></label>
      <datalist id="folders">{folders.map(folder => <option key={folder} value={folder}/>)}</datalist>
    </div>
    <label className="field">标签<input value={tags} placeholder="用逗号分隔多个标签" onChange={e => { setTags(e.target.value); form.changed() }}/></label>
    {variables.length > 0 && <>
      <h3>变量默认值</h3><VariableFields names={variables} values={draft.variables} set={values => patch({ variables: { ...draft.variables, ...values } })}/>
    </>}
    <VariableDefinitions names={variables} definitions={draft.variableDefs} set={variableDefs => patch({ variableDefs })}/>
  </Modal>
}
