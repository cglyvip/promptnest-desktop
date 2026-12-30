// Shared by the renderer and the desktop main process. Keep this module free
// of Node-only APIs: the same parser checks a pasted schema before sending
// and a model reply before it is stored as a completed result.

export const MAX_SCHEMA_BYTES = 20000
export const MAX_SCHEMA_DEPTH = 6
export const MAX_SCHEMA_PROPERTIES = 100
export const MAX_SCHEMA_ENUM = 100

const TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']
const TYPE_LABELS = { string: '字符串', number: '数字', integer: '整数', boolean: '布尔值', array: '数组', object: '对象', null: 'null' }
const KEYWORDS = new Set(['$schema', 'title', 'type', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum'])

export const EXAMPLE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: '一句话标题' },
    summary: { type: 'string', description: '两三句摘要' },
    tags: { type: 'array', items: { type: 'string' }, description: '三到五个标签' },
    score: { type: ['integer', 'null'], description: '0 到 100 的整数；无法判断时为 null' },
  },
  required: ['title', 'summary', 'tags', 'score'],
  additionalProperties: false,
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function fail(message) {
  throw new Error(message)
}
function sizeOf(value) {
  try { return new TextEncoder().encode(JSON.stringify(value)).length } catch { fail('JSON Schema 无法序列化，请只使用 JSON 支持的写法。') }
}
function typeList(schema) {
  return Array.isArray(schema.type) ? schema.type : [schema.type]
}

function checkNode(input, label, depth, counts) {
  if (!isPlain(input)) fail(label + ' 必须是 JSON Schema 对象。')
  if (depth > MAX_SCHEMA_DEPTH) fail(label + ' 超过 ' + MAX_SCHEMA_DEPTH + ' 层嵌套上限。')
  for (const key of Object.keys(input)) {
    if (!KEYWORDS.has(key)) {
      fail(label + ' 使用了不支持的 JSON Schema 关键字「' + key + '」。支持 object、array、string、number、integer、boolean、null，以及 enum、description。')
    }
  }
  if (input.$schema !== undefined && typeof input.$schema !== 'string') fail(label + ' 的 $schema 必须是字符串。')
  if (input.title !== undefined && typeof input.title !== 'string') fail(label + ' 的 title 必须是字符串。')
  let types = input.type
  if (typeof types === 'string') types = [types]
  if (!Array.isArray(types) || types.length === 0) fail(label + ' 请填写 type（object、array、string、number、integer、boolean 或 null）。')
  const seen = new Set()
  for (const type of types) {
    if (!TYPES.includes(type)) fail(label + ' 的 type 含不支持的类型「' + String(type) + '」。')
    if (seen.has(type)) fail(label + ' 的 type 重复。')
    seen.add(type)
  }
  const concrete = types.filter(type => type !== 'null')
  if (concrete.length > 1) fail(label + ' 的 type 只能写一个类型；可为空的字段请写 ["类型","null"]。')
  const primary = concrete[0] ?? 'null'
  const out = { type: typeof input.type === 'string' ? input.type : [...types] }
  if (input.description !== undefined) {
    if (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 1000) {
      fail(label + ' 的 description 需为 1 至 1000 字的说明。')
    }
    out.description = input.description.trim()
  }

  const hasObjectKeywords = input.properties !== undefined || input.required !== undefined || input.additionalProperties !== undefined
  const hasArrayKeywords = input.items !== undefined
  if (primary === 'object') {
    if (!isPlain(input.properties)) fail(label + ' 的 object 需要 properties 对象。')
    const keys = Object.keys(input.properties)
    if (keys.length === 0) fail(label + ' 的 properties 至少需要一个字段。')
    counts.properties += keys.length
    if (counts.properties > MAX_SCHEMA_PROPERTIES) fail('JSON Schema 的字段总数不能超过 ' + MAX_SCHEMA_PROPERTIES + ' 个。')
    for (const key of keys) {
      if (!key || key.length > 64 || key !== key.trim() || /[\x00-\x1f\x7f]/.test(key)) {
        fail(label + ' 的字段名需为 1 至 64 个字符，不带首尾空格或控制字符。')
      }
    }
    if (input.additionalProperties !== undefined && input.additionalProperties !== false) {
      fail(label + ' 的 additionalProperties 只能为 false（严格模式）。')
    }
    let required = keys
    if (input.required !== undefined) {
      if (!Array.isArray(input.required) || input.required.some(name => typeof name !== 'string')) {
        fail(label + ' 的 required 必须是字段名数组。')
      }
      const listed = new Set(input.required)
      if (listed.size !== input.required.length) fail(label + ' 的 required 有重复字段。')
      for (const name of listed) if (!keys.includes(name)) fail(label + ' 的 required 含不存在的字段「' + name + '」。')
      if (keys.some(key => !listed.has(key))) {
        fail(label + ' 的严格模式要求把所有字段列入 required；可选字段请写成 ["类型","null"]。')
      }
      required = keys
    }
    out.properties = Object.fromEntries(keys.map(key =>
      [key, checkNode(input.properties[key], label + ' 的字段「' + key + '」', depth + 1, counts)]))
    out.required = [...required]
    out.additionalProperties = false
  } else if (hasObjectKeywords) {
    fail(label + ' 的 properties、required、additionalProperties 只能用于 object 类型。')
  }
  if (primary === 'array') {
    if (!isPlain(input.items)) fail(label + ' 的 array 需要 items（只支持一个元素 Schema）。')
    out.items = checkNode(input.items, label + ' 的 items', depth + 1, counts)
  } else if (hasArrayKeywords) {
    fail(label + ' 的 items 只能用于 array 类型。')
  }
  if (input.enum !== undefined) {
    if (out.type !== 'string') fail(label + ' 的 enum 目前只支持 type: "string" 的字段。')
    if (!Array.isArray(input.enum) || input.enum.length === 0 || input.enum.length > MAX_SCHEMA_ENUM ||
      input.enum.some(item => typeof item !== 'string') || new Set(input.enum).size !== input.enum.length) {
      fail(label + ' 的 enum 需为 1 至 ' + MAX_SCHEMA_ENUM + ' 个不重复的字符串。')
    }
    out.enum = [...input.enum]
  }
  return out
}

// Validate and canonicalise a user supplied JSON Schema. The supported subset
// is the intersection of OpenAI strict mode, Anthropic structured outputs and
// Gemini responseJsonSchema: every object is closed and lists all fields as
// required. Optional fields are expressed with a nullable type union.
export function checkSchema(input) {
  if (!isPlain(input)) fail('JSON Schema 的根节点必须是对象。')
  if (input.type !== 'object') fail('JSON Schema 的根节点必须是 type: "object"。')
  if (sizeOf(input) > MAX_SCHEMA_BYTES) fail('JSON Schema 不能超过 ' + (MAX_SCHEMA_BYTES / 1000) + ' KB。')
  return checkNode(input, '根 Schema', 1, { properties: 0 })
}

export function parseSchemaText(text) {
  let value
  try { value = JSON.parse(text) } catch { fail('JSON Schema 不是有效的 JSON，请检查逗号、引号和括号。') }
  return checkSchema(value)
}

function labelOfTypes(types) {
  return types.map(type => TYPE_LABELS[type] ?? type).join(' 或 ')
}
function nameOfValue(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return '数组'
  if (typeof value === 'string') return '字符串'
  if (typeof value === 'number') return Number.isInteger(value) ? '整数' : '小数'
  if (typeof value === 'boolean') return '布尔值'
  return '其他类型'
}
function matches(type, value) {
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isPlain(value)
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'string') return typeof value === 'string'
  if (type === 'boolean') return typeof value === 'boolean'
  return false
}
function visit(schema, value, path, errors) {
  if (errors.length >= 20) return
  const types = typeList(schema)
  if (!types.some(type => matches(type, value))) {
    errors.push(path + ' 应为' + labelOfTypes(types) + '，实际为' + nameOfValue(value) + '。')
    return
  }
  if (value === null) return
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(path + ' 的取值不在 enum 允许的字符串中。')
    return
  }
  if (isPlain(value)) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) errors.push(path + '.' + key + ' 不是 Schema 中定义的字段。')
    }
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) errors.push(path + '.' + key + ' 缺少必填字段。')
      else visit(schema.properties[key], value[key], path + '.' + key, errors)
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => visit(schema.items, item, path + '[' + index + ']', errors))
  }
}

// Return human-readable mismatches; an empty array means the parsed value fits
// the (already canonicalised) schema. Paths never echo the value itself.
export function validateValue(schema, value) {
  const errors = []
  visit(schema, value, '$', errors)
  return errors
}
