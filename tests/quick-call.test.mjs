import assert from 'node:assert/strict'
import test from 'node:test'
import { blankContent, savePrompt } from '../src/domain.mjs'
import { createWorkspace } from '../src/workspace.mjs'
import { stageDocuments } from '../src/replica.mjs'
import { quickCallEntries, quickCallText } from '../src/quick-call.mjs'

const template = savePrompt(null, {
  ...blankContent('image'), title: '水彩猫', content: '画一只{{颜色}}的猫', fields: { negative: '模糊' },
  variables: { 颜色: '橘色' },
})

test('quick call entries include only active marked prompts ordered by update time', () => {
  const quick = { ...template, quick: true, updatedAt: '2026-01-02T00:00:00.000Z' }
  const other = savePrompt(null, { ...blankContent('text'), title: '未标记', content: '正文' })
  const deleted = { ...template, id: 'del', quick: true, deletedAt: '2026-01-01T00:00:00.000Z' }
  const state = { ...createWorkspace({ examples: false }), replica: stageDocuments(createWorkspace({ examples: false }).replica, [quick, other, deleted]) }
  const entries = quickCallEntries(state)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, template.id)
  assert.equal(entries[0].title, '水彩猫')
})

test('quick call text is the rendered template with default values and no model request', () => {
  const text = quickCallText({ ...template, quick: true })
  assert.equal(text, '画一只橘色的猫\n\n[负面提示词]\n模糊')
})
