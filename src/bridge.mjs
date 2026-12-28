import { change, view } from './actions.mjs'
import { createWorkspace, makeBackup, parseBackup, mergeBackup } from './workspace.mjs'

function browserPreview() {
  const key = 'promptnest-workspace-v1'
  let state
  let notify
  function snapshot() {
    return { ...view(state), status: { mode: 'local' }, desktop: false }
  }
  return {
    async read() {
      const stored = localStorage.getItem(key)
      if (stored) state = JSON.parse(stored)
      else {
        const old = localStorage.getItem('promptnest-prompts-v1')
        state = old ? mergeBackup(createWorkspace({ examples: false }), parseBackup(old)).state : createWorkspace()
        localStorage.setItem(key, JSON.stringify(state))
      }
      return snapshot()
    },
    async change(command) {
      const { state: next, ...result } = change(state, command)
      localStorage.setItem(key, JSON.stringify(next))
      state = next
      notify?.(snapshot())
      return result
    },
    copy: text => navigator.clipboard.writeText(text),
    async exportFile(format, text) {
      const value = format === 'json' ? JSON.stringify(makeBackup(state)) : text
      const url = URL.createObjectURL(new Blob([value], { type: 'application/octet-stream' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'PromptNest.' + format
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1500)
      return true
    },
    subscribe(callback) {
      notify = callback
      return () => { notify = null }
    },
  }
}

export const api = window.nest ?? browserPreview()
export const errorText = error => error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

