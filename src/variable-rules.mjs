// Variable definitions are optional extensions stored on a prompt document.
// A prompt without definitions keeps the original placeholder behaviour.
export const VARIABLE_KINDS = ['text', 'number', 'choice']
export const VARIABLE_KIND_LABELS = { text: '文字', number: '数字', choice: '选项' }
export const MAX_VARIABLES = 64
export const MAX_OPTIONS = 20
export const MAX_OPTION_LENGTH = 80
export const MAX_DEFAULT_LENGTH = 8000

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit
const validName = name => bounded(name, 64) && Boolean(name.trim()) && !/[{}]/.test(name)
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/
const validNumber = text => NUMBER.test(String(text).trim()) && Number.isFinite(Number(text))

export function optionList(options) {
  return Array.isArray(options) ? options.flatMap(entry => typeof entry === 'string' && entry.trim() ? [entry] : []) : []
}

export function choiceOptions(def) {
  return optionList(def?.options)
}

// Editing needs the raw list including blank rows the user is still filling.
export function rawOptions(def) {
  return Array.isArray(def?.options) ? def.options.filter(entry => typeof entry === 'string') : []
}

// Problems are returned per variable name so the editor can explain exactly
// what must change without rejecting the whole prompt.
export function variableProblems(name, def) {
  const problems = []
  if (!validName(name)) problems.push('变量名不能包含花括号')
  if (!record(def)) return [...problems, '定义格式无效']
  if (!VARIABLE_KINDS.includes(def.kind)) problems.push('未知的变量类型')
  if (def.required !== undefined && typeof def.required !== 'boolean') problems.push('必填标记无效')
  if (def.default !== undefined && !bounded(def.default, MAX_DEFAULT_LENGTH)) problems.push('默认值超过 8000 字')
  if (def.kind === 'choice') {
    const options = choiceOptions(def)
    if (!options.length) problems.push('选项变量至少需要一个非空选项')
    if (options.length > MAX_OPTIONS) problems.push('选项变量最多 20 个选项')
    if (options.some(option => option.length > MAX_OPTION_LENGTH)) problems.push('选项最多 80 字')
    if (new Set(options).size !== options.length) problems.push('选项不能重复')
    if (def.default && !options.includes(def.default)) problems.push('默认值必须是已有选项之一')
  }
  if (def.kind !== 'choice' && def.options !== undefined) problems.push('只有选项变量可以包含选项列表')
  if (def.kind === 'number' && def.default !== undefined && def.default !== '' && !validNumber(def.default)) problems.push('数字变量的默认值必须是数字')
  return problems
}

export function isVariableDefinition(def) {
  if (!record(def)) return false
  const allowed = ['kind', 'required', 'default', 'options']
  if (Object.keys(def).some(key => !allowed.includes(key))) return false
  return variableProblems('检查', def).length === 0
}

export function definitionsValid(definitions) {
  if (definitions === undefined) return true
  return record(definitions) && Object.keys(definitions).length <= MAX_VARIABLES &&
    Object.entries(definitions).every(([name, def]) => validName(name) && isVariableDefinition(def))
}

// Normalisation is only used when saving: it drops names the prompt no longer
// contains and writes defaults/options in a predictable order.
export function normalizeDefinitions(definitions, names) {
  if (!record(definitions)) return undefined
  const result = {}
  for (const name of names) {
    const def = definitions[name]
    if (!record(def)) continue
    const next = { kind: VARIABLE_KINDS.includes(def.kind) ? def.kind : 'text' }
    if (def.required) next.required = true
    if (def.kind === 'choice') next.options = choiceOptions(def).map(option => option.trim()).filter(Boolean)
    if (typeof def.default === 'string' && def.default !== '') next.default = def.default
    result[name] = next
  }
  return Object.keys(result).length ? result : undefined
}

export function definitionFor(def) {
  return isVariableDefinition(def) ? def : { kind: 'text' }
}

// A single place that decides whether one filled value is acceptable. Empty
// values are handled separately because unfilled variables are allowed to be
// copied with placeholders preserved.
export function valueProblem(name, def, value) {
  const text = typeof value === 'string' ? value : ''
  if (!text.trim()) return def?.required ? name + ' 为必填变量' : ''
  if (def?.kind === 'choice' && !choiceOptions(def).includes(text)) return name + ' 只能从选项中选择'
  if (def?.kind === 'number' && !validNumber(text)) return name + ' 需要填写数字'
  return ''
}

// Returns the names of variables that cannot be copied yet: unfilled required
// variables and filled values that do not satisfy their declared type.
export function unfilledRequired(prompt, values, names) {
  return names.filter(name => {
    const def = prompt.variableDefs?.[name]
    const value = Object.hasOwn(values, name) ? values[name] : prompt.variables?.[name]
    return Boolean(def?.required) && !(typeof value === 'string' && value.trim())
  })
}

export function invalidValues(prompt, values, names) {
  return names.flatMap(name => {
    const def = prompt.variableDefs?.[name]
    const value = Object.hasOwn(values, name) ? values[name] : prompt.variables?.[name]
    const problem = valueProblem(name, def, value ?? '')
    return problem ? [problem] : []
  })
}

export const MAX_COMBINATIONS = 12
export const MAX_COMBINATION_NAME = 48
const ID = /^[a-zA-Z0-9_-]{1,80}$/

export function validCombinations(list) {
  if (list === undefined) return true
  if (!Array.isArray(list) || list.length > MAX_COMBINATIONS) return false
  const names = new Set()
  for (const item of list) {
    if (!record(item) || typeof item.id !== 'string' || !ID.test(item.id) || names.has(item.id)) return false
    names.add(item.id)
    if (!bounded(item.name, MAX_COMBINATION_NAME) || !item.name.trim()) return false
    if (!record(item.values) || Object.keys(item.values).length > MAX_VARIABLES) return false
    if (!Object.entries(item.values).every(([key, value]) => nonEmptyName(key) && bounded(value, MAX_DEFAULT_LENGTH))) return false
  }
  return true
}

const nonEmptyName = key => bounded(key, 64) && Boolean(key.trim())
