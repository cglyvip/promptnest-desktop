import assert from 'node:assert/strict'
import test from 'node:test'
import { blankContent, isDocument, promptContent, promptSections, savePrompt, BUILTIN_TYPES } from '../src/domain.mjs'
import {
  definitionsValid, invalidValues, normalizeDefinitions, unfilledRequired, validCombinations, variableProblems,
} from '../src/variable-rules.mjs'

const base = () => savePrompt(null, { ...blankContent('text'), title: '规则', content: '画{{数量}}只{{颜色}}的猫' })

test('variable definitions accept text, number and single-choice options', () => {
  const doc = { ...base(), variableDefs: {
    数量: { kind: 'number', required: true, default: '3' },
    颜色: { kind: 'choice', options: ['橘色', '黑色'], default: '橘色' },
  } }
  assert.equal(isDocument(doc), true)
  assert.equal(definitionsValid(doc.variableDefs), true)
  assert.deepEqual(variableProblems('数量', doc.variableDefs.数量), [])
  assert.deepEqual(variableProblems('颜色', doc.variableDefs.颜色), [])
})

test('definitions reject invalid kinds, empty options, duplicates and number defaults', () => {
  assert.ok(variableProblems('x', { kind: 'date' }).length > 0)
  assert.ok(variableProblems('x', { kind: 'choice', options: [] }).length > 0)
  assert.ok(variableProblems('x', { kind: 'choice', options: ['a', 'a'] }).length > 0)
  assert.ok(variableProblems('x', { kind: 'choice', options: ['a'], default: 'b' }).length > 0)
  assert.ok(variableProblems('x', { kind: 'number', default: '3 只' }).length > 0)
  assert.ok(variableProblems('x', { kind: 'text', options: ['a'] }).length > 0)
  assert.equal(isDocument({ ...base(), variableDefs: { 数量: { kind: 'choice', options: [] } } }), false)
})

test('filled values respect required, number and choice constraints without blocking plain text', () => {
  const doc = { ...base(), variableDefs: {
    数量: { kind: 'number', required: true },
    颜色: { kind: 'choice', options: ['橘色', '黑色'] },
  } }
  assert.deepEqual(unfilledRequired(doc, {}, ['数量', '颜色']), ['数量'])
  assert.deepEqual(unfilledRequired(doc, { 数量: '2' }, ['数量', '颜色']), [])
  assert.deepEqual(invalidValues(doc, { 数量: '两只', 颜色: '白色' }, ['数量', '颜色']), ['数量 需要填写数字', '颜色 只能从选项中选择'])
  assert.deepEqual(invalidValues(doc, { 数量: '2', 颜色: '黑色' }, ['数量', '颜色']), [])
  assert.deepEqual(invalidValues(base(), { 数量: '任意文字' }, ['数量']), [])
})

test('normalised definitions drop removed variables and empty kinds, and combinations stay bounded', () => {
  const normalized = normalizeDefinitions({
    数量: { kind: 'number', required: true, default: '2', junk: 1 },
    颜色: { kind: 'choice', options: [' 橘色 ', '', '黑色'] },
    已移除: { kind: 'text' },
  }, ['数量', '颜色'])
  assert.deepEqual(normalized, {
    数量: { kind: 'number', required: true, default: '2' },
    颜色: { kind: 'choice', options: ['橘色', '黑色'] },
  })
  assert.equal(validCombinations([{ id: 'v1', name: '橘猫', values: { 颜色: '橘色' } }]), true)
  assert.equal(validCombinations([{ id: 'v1', name: '', values: {} }]), false)
  assert.equal(validCombinations([{ id: 'v1', name: 'a', values: {} }, { id: 'v1', name: 'b', values: {} }]), false)
  assert.equal(validCombinations(Array.from({ length: 13 }, (_, i) => ({ id: 'v' + i, name: 'n' + i, values: {} }))), false)
})

test('prompt content round-trips definitions and combinations, and old prompts stay valid', () => {
  const doc = { ...base(), variableDefs: { 数量: { kind: 'number', required: true } },
    variableSets: [{ id: 'set1', name: '常用', values: { 数量: '2', 颜色: '橘色' } }] }
  assert.equal(isDocument(doc), true)
  const copy = promptContent(doc)
  assert.deepEqual(copy.variableDefs, doc.variableDefs)
  assert.deepEqual(copy.variableSets, doc.variableSets)
  const legacy = promptContent(base())
  assert.equal(Object.hasOwn(legacy, 'variableDefs'), false)
  assert.equal(Object.hasOwn(legacy, 'variableSets'), false)
  assert.equal(isDocument(base()), true)
})

test('prompt sections separate positive text, negative prompt and parameters', () => {
  const doc = savePrompt(null, { ...blankContent('image'), title: '分段', content: '一只{{动物}}',
    fields: { negative: '不要{{坏项}}', ratio: '16:9', style: '水彩' }, variables: { 动物: '猫', 坏项: '模糊' } })
  const sections = promptSections(doc, BUILTIN_TYPES[1], doc.variables)
  assert.equal(sections.positive, '一只猫')
  assert.equal(sections.negative, '不要模糊')
  assert.deepEqual(sections.parameters.map(entry => entry.label), ['画幅比例', '构图与风格'])
  assert.deepEqual(sections.parameters.map(entry => entry.text), ['16:9', '水彩'])
})
