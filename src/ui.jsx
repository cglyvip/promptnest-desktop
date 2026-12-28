import React, { useEffect, useRef } from 'react'
import {
  MessageSquareText, Image, Clapperboard, Headphones, Code2, Megaphone, Shapes,
  X, HardDrive, CloudCheck, CloudAlert, RefreshCw, Star, Check, TriangleAlert,
} from 'lucide-react'
import { getType } from './domain.mjs'
import { shotTextFields } from './shot-schema.mjs'

const icons = { text: MessageSquareText, image: Image, video: Clapperboard, audio: Headphones, code: Code2, marketing: Megaphone }

export function TypeIcon({ type, size = 17 }) {
  const Icon = icons[type.id] ?? Shapes
  return <Icon size={size} className={'tone ' + type.tone}/>
}

export function formatDate(value, full = false) {
  const date = new Date(value)
  const pad = number => String(number).padStart(2, '0')
  const day = pad(date.getMonth() + 1) + '/' + pad(date.getDate())
  if (full) return date.getFullYear() + '/' + day + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  if (date.toDateString() === new Date().toDateString()) return pad(date.getHours()) + ':' + pad(date.getMinutes())
  return date.getFullYear() === new Date().getFullYear() ? day : date.getFullYear() + '/' + day
}

export function IconButton({ label, children, className = '', ...props }) {
  return <button type="button" title={label} aria-label={label} className={'icon-button ' + className} {...props}>{children}</button>
}

export function Favorite({ prompt, toggle }) {
  return <IconButton className={prompt.favorite ? 'favorite' : ''} label={prompt.favorite ? '取消收藏' : '收藏'}
    onClick={() => toggle(prompt)} aria-pressed={prompt.favorite}>
    <Star size={17} fill={prompt.favorite ? 'currentColor' : 'none'}/>
  </IconButton>
}

export function SyncLabel({ status }) {
  if (status.mode === 'local') return <><HardDrive size={16}/>仅本机</>
  if (status.busy) return <><RefreshCw size={16} className="spinning"/>正在同步</>
  if (status.unverified) return <span className="warn inline"><CloudAlert size={16}/>{status.paused ? '验证已暂停' : '待验证连接'}</span>
  if (status.error) return <span className="warn inline"><CloudAlert size={16}/>同步失败</span>
  if (status.pending || !status.lastSyncAt) return <><RefreshCw size={15}/>等待同步{status.pending ? ' · ' + status.pending : ''}</>
  return <><CloudCheck size={17} className="green tone"/>{status.mode === 'folder' ? '目录已同步' : status.mode === 'webdav' ? 'WebDAV 已同步' : '已同步'}</>
}

export function Notice({ error }) {
  return error ? <div className="error" role="alert"><TriangleAlert size={16}/>{error}</div> : null
}

export function Modal({ title, children, onClose, wide, footer, onSave }) {
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    node.querySelector('[data-focus]')?.focus()
    return () => node.close()
  }, [])
  return <dialog className={wide ? 'modal wide' : 'modal'} ref={dialog} aria-label={title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onKeyDown={event => {
      if (event.ctrlKey && (event.key.toLowerCase() === 's' || event.key === 'Enter') && onSave) {
        event.preventDefault()
        onSave()
      }
    }}>
    <header className="modal-top"><h2>{title}</h2><IconButton label="关闭" onClick={onClose}><X size={19}/></IconButton></header>
    <div className="modal-body">{children}</div>
    {footer && <footer className="modal-foot">{footer}</footer>}
  </dialog>
}

export function FormFooter({ error, busy, onClose, onSave, extra, label = '保存' }) {
  return <>
    <Notice error={error}/>
    <div className="buttons end">
      <button className="btn" onClick={onClose} disabled={busy}>取消</button>
      {extra}
      <button className="btn primary" onClick={onSave} disabled={busy}><Check size={16}/>{label}</button>
    </div>
  </>
}

export function Highlight({ text }) {
  return <>{text.split(/({{\s*[^{}\n]+?\s*}})/g).map((segment, index) => index % 2 ? <mark key={index}>{segment}</mark> : segment)}</>
}

export function searchableText(doc, types) {
  return [
    doc.title, doc.description, doc.model, doc.folder, ...doc.tags,
    getType(types, doc.typeId).name, doc.format === 'plain' ? doc.content : doc.messages.map(message => message.content).join(' '),
    ...Object.values(doc.fields), ...Object.values(doc.variables),
    ...(doc.studio ? [doc.studio.title, doc.studio.imageModel, ...Object.keys(shotTextFields(doc.studio)).map(key => doc.studio[key])] : []),
  ].join('\n').toLowerCase()
}
