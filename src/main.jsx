import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Search, Plus, Star, Clock3, Trash2, Folder, ArrowDownUp, SlidersHorizontal, LayoutGrid, Sparkles,
  ArrowLeftRight, PanelLeftClose, PanelLeftOpen, Check, CircleAlert, FolderSync, Clapperboard, X, Pencil, FolderOpen, ChevronRight, Images,
  Bolt,
} from 'lucide-react'
import { api, errorText } from './bridge.mjs'
import { BUILTIN_TYPES, getType, promptContent, now, promptOutput } from './domain.mjs'
import { Favorite, IconButton, TypeIcon, SyncLabel, formatDate, searchableText } from './ui.jsx'
import { TypeEditor, PromptEditor } from './editors.jsx'
import { Detail } from './detail.jsx'
import { Studio } from './Studio.jsx'
import { Generation } from './Generation.jsx'
import { Assets } from './Assets.jsx'
import { QuickCall } from './QuickCall.jsx'
import { frameRatio, makeShot } from './shot.mjs'
import { SyncSettings, Transfer } from './settings.jsx'
import mark from './mark.png'
import './styles.css'
import './assets.css'
import './reuse.css'

const mainNav = [
  ['all', '全部提示词', LayoutGrid], ['favorite', '我的收藏', Star], ['recent', '最近使用', Clock3],
  ['conflicts', '冲突副本', CircleAlert], ['trash', '回收站', Trash2],
]
const sorts = [['updated', '最近更新'], ['created', '最近创建'], ['title', '标题排序'], ['usage', '使用最多'], ['recent', '最近使用']]

function Sidebar({ collapsed, collapse, types, counts, route, navigate, folders, folder, selectFolder, open }) {
  return <aside className={'sidebar' + (collapsed ? ' collapsed' : '')}>
    <div className="brand"><img src={mark}/><strong>PromptNest</strong>
      <IconButton label={collapsed ? '展开侧栏' : '收起侧栏'} onClick={collapse}>
        {collapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}
      </IconButton>
    </div>
    <div className="side-scroll">
      {api.ai && <button className="nav-item ai-entry" title="AI 创作" onClick={() => open({ key: 'generate' })}>
        <Sparkles size={17}/><span>AI 创作</span><ChevronRight size={15}/>
      </button>}
      {api.assets && <button className={'nav-item assets-entry ' + (route === 'assets' ? 'active' : '')} title="创作素材" onClick={() => navigate('assets')}>
        <Images size={17}/><span>创作素材</span><ChevronRight size={15}/>
      </button>}
      {api.quick && <button className={'nav-item quick-entry ' + (route === 'quick' ? 'active' : '')} title="快速调用" onClick={() => navigate('quick')}>
        <Bolt size={17}/><span>快速调用</span><ChevronRight size={15}/>
      </button>}
      <button className={'nav-item studio-entry ' + (route === 'studio' ? 'active' : '')} title="影像工作台" onClick={() => navigate('studio')}>
        <Clapperboard size={17}/><span>影像工作台</span><ChevronRight size={15}/>
      </button>
      <nav>{mainNav.map(([id, label, Icon]) => {
        if (id === 'conflicts' && !counts[id]) return null
        return <button key={id} title={label} className={'nav-item ' + (route === id ? 'active' : '')} onClick={() => navigate(id)}>
          <Icon size={17}/><span>{label}</span>{counts[id] > 0 && <small>{counts[id]}</small>}
        </button>
      })}</nav>
      <div className="side-label"><span>提示词类型</span><IconButton label="新建自定义类型" onClick={() => open({ key: 'type' })}><Plus size={15}/></IconButton></div>
      <nav>{types.map(type => {
        const id = 'type-' + type.id
        return <div key={id} className="nav-row">
          <button title={type.name} className={'nav-item ' + (route === id ? 'active' : '')} onClick={() => navigate(id)}>
            <TypeIcon type={type}/><span>{type.name}{type.conflictOf ? '（副本）' : ''}</span><small>{counts[id] ?? 0}</small>
          </button>
          {type.kind && <IconButton label={'编辑类型 ' + type.name} className="edit-type" onClick={() => open({ key: 'type', previous: type })}><Pencil size={13}/></IconButton>}
        </div>
      })}</nav>
      {folders.length > 0 && <>
        <div className="side-label"><span>文件夹</span></div>
        <nav>{folders.map(item => <button key={item} title={item} className={'nav-item ' + (item === folder ? 'active' : '')} onClick={() => selectFolder(item)}>
          <Folder size={16}/><span>{item}</span><small>{counts['folder-' + item]}</small>
        </button>)}</nav>
      </>}
    </div>
    <nav className="side-bottom">
      <button className="nav-item" title="导入与导出" onClick={() => open({ key: 'transfer' })}><ArrowLeftRight size={17}/><span>导入与导出</span></button>
      <button className="nav-item" title="同步设置" onClick={() => open({ key: 'sync' })}><FolderSync size={17}/><span>同步设置</span></button>
    </nav>
  </aside>
}

function Entry({ prompt, types, active, select, toggle, usage, recent }) {
  const type = getType(types, prompt.typeId)
  const summary = prompt.description || promptOutput(prompt, type, {}).slice(0, 130)
  return <article className={'entry' + (active ? ' selected' : '')}>
    <button className="entry-main" onClick={select} aria-pressed={active}>
      <div className="entry-heading">
        <span className={'entry-icon tone ' + type.tone}><TypeIcon type={type} size={16}/></span>
        <strong>{prompt.title}</strong>
      </div>
      <p>{summary}</p>
      <div className="entry-meta">
        <span>{prompt.conflictOf ? '冲突副本' : type.name}</span>
        {prompt.tags[0] && <span className="mini-tag">#{prompt.tags[0]}</span>}
        <time>{formatDate(recent && usage ? usage.at : prompt.updatedAt)}</time>
      </div>
    </button>
    {!prompt.deletedAt && <Favorite prompt={prompt} toggle={toggle}/>}
  </article>
}

function App({ data }) {
  const { documents, usage, status, desktop } = data
  const [collapsed, setCollapsed] = useState(false)
  const [studioSource, setStudioSource] = useState(null)
  const [route, setRoute] = useState('all')
  const [selectedId, select] = useState(null)
  const [dialog, open] = useState(null)
  const [editCount, setEditCount] = useState(0)
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState('')
  const [tag, setTag] = useState('')
  const [sort, setSort] = useState('updated')
  const [filter, setFilter] = useState(false)
  const [limit, setLimit] = useState(60)
  const [feedback, setFeedback] = useState(null)
  const search = useRef(null)
  const list = useRef(null)
  const typeId = route.startsWith('type-') ? route.slice(5) : null
  const { types, active, prompts, tags, folders, counts, haystacks } = useMemo(() => {
    const types = [...BUILTIN_TYPES, ...documents.filter(doc => doc.kind === 'type' && !doc.deletedAt)]
    const prompts = documents.filter(doc => doc.kind === 'prompt')
    const active = prompts.filter(doc => !doc.deletedAt)
    const counts = { all: active.length, trash: prompts.length - active.length, favorite: 0, recent: 0, conflicts: 0 }
    const folders = new Set()
    const tags = new Set()
    for (const doc of active) {
      if (doc.favorite) counts.favorite++
      if (usage[doc.id]) counts.recent++
      if (doc.conflictOf) counts.conflicts++
      const key = 'type-' + doc.typeId
      counts[key] = (counts[key] ?? 0) + 1
      if (doc.folder) {
        folders.add(doc.folder)
        const name = 'folder-' + doc.folder
        counts[name] = (counts[name] ?? 0) + 1
      }
    }
    for (const doc of prompts) for (const tag of doc.tags) tags.add(tag)
    const haystacks = new Map(prompts.map(doc => [doc.id, searchableText(doc, types)]))
    return { types, active, prompts, counts, folders: [...folders].sort(), tags: [...tags].sort(), haystacks }
  }, [documents, usage])
  const filtered = useMemo(() => {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const result = prompts.filter(p => {
      if (Boolean(p.deletedAt) !== (route === 'trash')) return false
      if (route === 'favorite' && !p.favorite || route === 'recent' && !usage[p.id] || route === 'conflicts' && !p.conflictOf) return false
      if (typeId && p.typeId !== typeId || tag && !p.tags.includes(tag) || folder && p.folder !== folder) return false
      return words.every(word => haystacks.get(p.id).includes(word))
    })
    return result.sort((a, b) => {
      if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      if (sort === 'created') return b.createdAt.localeCompare(a.createdAt)
      if (sort === 'usage') return (usage[b.id]?.count ?? 0) - (usage[a.id]?.count ?? 0)
      if (sort === 'recent') return (usage[b.id]?.at ?? '').localeCompare(usage[a.id]?.at ?? '')
      if (route === 'trash') return b.deletedAt.localeCompare(a.deletedAt)
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [prompts, usage, route, typeId, tag, folder, query, sort, haystacks])
  const selected = filtered.find(doc => doc.id === selectedId) ?? filtered[0]
  const original = selected?.conflictOf ? prompts.find(item => item.id === selected.conflictOf) : null
  const title = folder || (typeId ? getType(types, typeId).name : mainNav.find(([id]) => id === route)?.[1]) || '全部提示词'
  const notify = (message, error = false) => setFeedback({ message, error })
  useEffect(() => {
    if (!feedback) return
    const id = setTimeout(() => setFeedback(null), feedback.error ? 5200 : 2300)
    return () => clearTimeout(id)
  }, [feedback])
  useEffect(() => {
    const stopCopied = api.quick?.onCopied(message => notify(message))
    const stopFocus = api.quick?.onFocus(() => navigate('quick'))
    return () => { stopCopied?.(); stopFocus?.() }
  }, [])
  useEffect(() => {
    setLimit(60)
    list.current?.scrollTo(0, 0)
  }, [route, query, sort, folder, tag])
  function navigate(id = 'all', selection = null, source = null) {
    setStudioSource(source)
    setRoute(id)
    setTag('')
    setFolder('')
    setQuery('')
    setFilter(false)
    setSort(id === 'recent' ? 'recent' : 'updated')
    select(selection)
    list.current?.scrollTo(0, 0)
  }
  function create() {
    open({ key: 'prompt', typeId: typeId ?? 'text', folder, tag })
  }
  function close() { open(null) }
  function onSaved(id, stale) {
    const savedType = dialog.key === 'type'
    close()
    if (savedType) navigate('type-' + id)
    else {
      setEditCount(count => count + 1)
      navigate('all', id)
    }
    notify(stale ? '原记录已更新，本次保存为冲突副本。' : savedType ? '已保存自定义类型' : '已保存提示词')
  }
  async function mutate(prompt, patch, message, go = false) {
    try {
      const doc = { ...prompt, ...patch, updatedAt: now() }
      await api.change({ action: 'put', doc, previous: prompt })
      if (message) notify(message)
      if (go) navigate('all', prompt.id)
    } catch (error) { notify(errorText(error), true) }
  }
  const toggle = prompt => mutate(prompt, { favorite: !prompt.favorite })
  useEffect(() => {
    function shortcut(e) {
      if (dialog || route === 'studio' || e.isComposing || !e.ctrlKey) return
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        create()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [dialog, route, typeId, folder, tag])
  const modal = { onClose: close, onSaved, types }
  return <div className="app">
    <Sidebar collapsed={collapsed} collapse={() => setCollapsed(!collapsed)} route={folder ? '' : route} types={types}
      counts={counts} navigate={navigate} open={open} folders={folders} folder={folder} selectFolder={value => { navigate(); setFolder(value) }}/>
    {route === 'studio' ? <Studio key={studioSource?.start?.id} source={studioSource} prompts={active} notify={notify} jump={id => navigate('all', id)}/> :
    route === 'assets' ? <Assets notify={notify} back={() => navigate('all')}/> :
    route === 'quick' ? <QuickCall notify={notify} back={() => navigate('all')}/> :
    <main>
      <header className="topbar">
        <div className="search">
          <Search size={18}/>
          <input ref={search} placeholder="搜索提示词、标签或内容" aria-label="搜索提示词" value={query} onChange={e => { setQuery(e.target.value); select(null) }}
            onKeyDown={e => { if (e.key === 'Escape') setQuery('') }}/>
          {query ? <IconButton label="清空搜索" onClick={() => setQuery('')}><X size={15}/></IconButton> : <kbd>Ctrl K</kbd>}
        </div>
        <div className="buttons">
          <button className="sync-status" title={status.error || '打开同步设置'} onClick={() => open({ key: 'sync' })}><SyncLabel status={status}/></button>
          <button className="btn primary new" title="新建提示词 (Ctrl+N)" onClick={create}><Plus size={18}/>新建提示词</button>
        </div>
      </header>
      <div className="workspace">
        <section className="library" aria-label="提示词列表">
          <div className="library-head">
            <div className="group-head">
              <h2>{title}</h2><span className="number">{filtered.length}</span>
              <div className="buttons compact">
                <div className="sort-select" title={sorts.find(item => item[0] === sort)[1]}>
                  <ArrowDownUp size={16}/><select aria-label="排序方式" value={sort} onChange={e => setSort(e.target.value)}>
                    {sorts.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                  </select>
                </div>
                <IconButton label="标签筛选" className={filter || tag ? 'accent' : ''} onClick={() => setFilter(!filter)}><SlidersHorizontal size={17}/></IconButton>
              </div>
            </div>
            {(filter || tag) && <div className="filter-row">
              <select aria-label="选择标签" value={tag} onChange={e => setTag(e.target.value)}>
                <option value="">全部标签</option>{tags.map(tag => <option key={tag} value={tag}>#{tag}</option>)}
              </select>
              <IconButton label="清除标签筛选" onClick={() => { setTag(''); setFilter(false) }}><X size={15}/></IconButton>
            </div>}
          </div>
          <div className="list" ref={list} onScroll={e => {
            const el = e.currentTarget
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 360 && limit < filtered.length) setLimit(limit + 60)
          }}>
            {filtered.slice(0, limit).map(prompt => <Entry key={prompt.id} prompt={prompt} types={types} active={selected?.id === prompt.id}
              toggle={toggle} select={() => select(prompt.id)} usage={usage[prompt.id]} recent={sort === 'recent'}/>)}
            {!filtered.length && <div className="blank"><Search size={23}/><strong>{query || tag ? '没有匹配的提示词' : '这里还没有提示词'}</strong>
              {query || tag ? <button className="link" onClick={() => { setQuery(''); setTag('') }}>清除筛选</button>
                : <button className="link" onClick={() => navigate()}>查看全部提示词<ChevronRight size={15}/></button>}</div>}
          </div>
        </section>
        {selected ? <Detail key={selected.id + ':' + editCount} prompt={selected} usage={usage[selected.id]} types={types} toggle={toggle} mutate={mutate}
          edit={previous => open({ key: 'prompt', previous })} notify={notify} select={select}
          openStudio={(prompt, values) => navigate('studio', null, { prompt, values })}
          generate={seed => open({ key: 'generate', seed })}
          original={original} viewOriginal={() => navigate(original.deletedAt ? 'trash' : 'all', original.id)}
          duplicate={p => open({ key: 'prompt', initial: { ...promptContent(p), title: p.title.slice(0, 145) + ' · 副本' } })}
          chooseTag={value => { navigate(route === 'trash' ? 'trash' : 'all', selected.id); setTag(value); setFilter(true) }}/>
          : <section className="blank detail-empty"><FolderOpen size={34}/><strong>{route === 'trash' ? '回收站为空' : '暂无可显示的内容'}</strong>
            {route !== 'trash' && <button className="btn" onClick={create}><Plus size={16}/>新建提示词</button>}</section>}
      </div>
    </main>}
    {dialog?.key === 'generate' && <Generation seed={dialog.seed} notify={notify} close={close} applyFrame={(key, frame, job) => {
      const start = { ...makeShot('blank'), title: job.title.slice(0, 90), first: frame, stage: key === 'next' ? 2 : 1,
        ratio: frameRatio(frame) }
      if (job.kind === 'image') {
        start.imageModel = job.model.slice(0, 140)
        start.subject = job.request.prompt.slice(0, 30000)
      }
      navigate('studio', null, { start })
    }}/>}
    {dialog?.key === 'prompt' && <PromptEditor {...modal} previous={dialog.previous} initial={dialog.initial}
      typeId={dialog.typeId} folder={dialog.folder} tag={dialog.tag} folders={folders}/>}
    {dialog?.key === 'type' && <TypeEditor {...modal} previous={dialog.previous}/>}
    {dialog?.key === 'sync' && <SyncSettings status={status} desktop={desktop} onClose={close} notify={notify}/>}
    {dialog?.key === 'transfer' && <Transfer prompts={active} types={types} onClose={close} notify={notify} imported={() => { close(); navigate() }}/>}
    {feedback && <div className={'toast' + (feedback.error ? ' failure' : '')} role="status" popover="manual" ref={element => {
      if (element && !element.matches(':popover-open')) element.showPopover()
    }}>{feedback.error ? <CircleAlert size={17}/> : <Check size={17}/>}{feedback.message}</div>}
  </div>
}

function Root() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const stop = api.subscribe(update => setData(current => update.documents ? update : current && { ...current, ...update }))
    api.read().then(setData).catch(cause => setError(errorText(cause)))
    return stop
  }, [])
  if (error) return <div className="blank"><CircleAlert size={28}/><strong>无法读取资料库</strong>{error}</div>
  if (!data) return <div className="blank">正在打开资料库…</div>
  return <App data={data}/>
}

createRoot(document.getElementById('root')).render(<Root/>)
