import React, { useEffect, useState } from 'react'
import { Bolt, ClipboardCopy, RefreshCw, Check, CircleAlert, Keyboard } from 'lucide-react'
import { api, errorText } from './bridge.mjs'

export function QuickCall({ notify, back }) {
  const [entries, setEntries] = useState([])
  const [shortcut, setShortcut] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const quick = api.quick
  async function load() {
    if (!quick) return setLoading(false)
    try {
      setEntries(await quick.list())
      const settings = await quick.settings({})
      setShortcut(settings.shortcut)
      setDraft(settings.shortcut)
      setError(settings.error || '')
    } catch (cause) { setError(errorText(cause)) }
    finally { setLoading(false) }
  }
  useEffect(() => { load(); const stop = quick?.onCopied(message => notify(message)); return stop }, [])
  async function copy(entry) {
    try { await quick.copy(entry.id); notify('已复制：' + entry.title) }
    catch (cause) { notify(errorText(cause), true) }
  }
  async function saveShortcut() {
    try {
      const result = await quick.settings({ shortcut: draft })
      setShortcut(result.shortcut); setDraft(result.shortcut); setError(result.error || '')
      if (!result.error) notify(result.shortcut ? '已设置快速调用快捷键 ' + result.shortcut : '已清除快速调用快捷键')
    } catch (cause) { setError(errorText(cause)) }
  }
  return <main className="quick-page">
    <header className="quick-header">
      <div className="inline"><Bolt size={19}/><h2>快速调用</h2></div>
      <div className="buttons"><button className="btn" onClick={() => back()}><RefreshCw size={15}/>返回提示词库</button></div>
    </header>
    <p className="hint quick-intro">在提示词详情点「更多操作 → 加入快速调用」，这条提示词就会出现在这里和系统托盘菜单里。快速调用复制的是保存的模板与默认变量值，不会调用模型；不填必填变量时保留占位符。</p>
    <section className="quick-list" aria-label="快速调用列表">
      {loading && <div className="blank">正在读取快速调用…</div>}
      {!loading && !entries.length && <div className="blank"><Bolt size={30}/><strong>还没有快速调用提示词</strong>
        <span>打开一条提示词，在「更多操作」中将它加入快速调用。</span></div>}
      {entries.map(entry => <article className="quick-card" key={entry.id}>
        <header><strong>{entry.title}</strong><small>{entry.type}</small></header>
        <pre>{entry.text}</pre>
        <button className="btn small" onClick={() => copy(entry)}><ClipboardCopy size={14}/>复制</button>
      </article>)}
    </section>
    <section className="quick-shortcut">
      <div className="group-head"><h3 className="inline"><Keyboard size={15}/>全局快捷键</h3></div>
      <p className="hint">按下后把 PromptNest 带到前台并打开快速调用。留空可清除。格式示例：CommandOrControl+Shift+F9。快捷键被占用时会在下方提示。</p>
      <div className="inline quick-shortcut-row">
        <input aria-label="快速调用快捷键" value={draft} maxLength={60} placeholder="CommandOrControl+Shift+F9" onChange={event => setDraft(event.target.value)}/>
        <button className="btn" onClick={saveShortcut}><Check size={15}/>保存快捷键</button>
        {shortcut && <small className="muted">当前：{shortcut}</small>}
      </div>
      {error && <div className="error" role="alert"><CircleAlert size={15}/>{error}</div>}
      {!quick && <p className="hint">浏览器预览中不提供系统托盘和全局快捷键。</p>}
    </section>
  </main>
}
