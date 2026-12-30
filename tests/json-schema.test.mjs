import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkSchema, parseSchemaText, validateValue, EXAMPLE_SCHEMA, MAX_SCHEMA_BYTES } from '../src/json-schema.mjs'

const schema = checkSchema({
  type: 'object',
  properties: {
    title: { type: 'string', description: '标题' },
    tags: { type: 'array', items: { type: 'string' } },
    score: { type: ['integer', 'null'] },
    level: { type: 'string', enum: ['低', '中', '高'] },
  },
  required: ['title', 'tags', 'score', 'level'],
  additionalProperties: false,
})

test('A strict object schema is canonicalised and its optional fields stay nullable', () => {
  assert.deepEqual(schema.required, ['title', 'tags', 'score', 'level'])
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.properties.score.type, ['integer', 'null'])
  assert.deepEqual(checkSchema(EXAMPLE_SCHEMA), EXAMPLE_SCHEMA)
  assert.deepEqual(parseSchemaText(JSON.stringify(EXAMPLE_SCHEMA)), EXAMPLE_SCHEMA)
})

test('The accepted subset rejects anything the four strict providers cannot all enforce', () => {
  const base = { type: 'object', properties: { a: { type: 'string' } } }
  // Omitting required means every property is required, and a closed object is canonical.
  const implied = checkSchema(base)
  assert.deepEqual(implied.required, ['a'])
  assert.equal(implied.additionalProperties, false)
  for (const bad of [
    { type: 'array', items: { type: 'string' } },
    { type: 'object', properties: {}, required: [], additionalProperties: false },
    { type: 'object', properties: { a: { type: 'string' } }, required: ['a', 'missing'], additionalProperties: false },
    { type: 'object', properties: { a: { type: 'number', minimum: 0 } }, additionalProperties: false },
    { type: 'object', properties: { a: { type: 'string', maxLength: 5 } } },
    { type: 'object', properties: { a: { type: ['string', 'number'] } } },
    { type: 'object', properties: { a: { type: 'object' } } },
    { type: 'object', properties: { a: { type: 'string', enum: [1, 2] } } },
    { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true },
    { type: 'object', properties: { ' a': { type: 'string' } } },
    { type: 'string' },
  ]) assert.throws(() => checkSchema(bad), /Schema|strict|required|type|properties|enum|additionalProperties|不支持/)
})

test('Schema size, depth, property count and JSON syntax limits are enforced before sending', () => {
  let deep = { type: 'string' }
  for (let i = 0; i < 8; i++) deep = { type: 'object', properties: { a: deep }, additionalProperties: false }
  assert.throws(() => checkSchema(deep), /层/)
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => ['k' + i, { type: 'string' }]))
  assert.throws(() => checkSchema({ type: 'object', properties: many }), /字段总数/)
  const huge = { type: 'object', properties: { a: { type: 'string', description: 'x'.repeat(MAX_SCHEMA_BYTES) } } }
  assert.throws(() => checkSchema(huge), /KB/)
  assert.throws(() => parseSchemaText('{bad'), /有效的 JSON/)
})

test('Model replies are checked against the schema with readable field paths', () => {
  const good = { title: '标题', tags: ['a', 'b'], score: 99, level: '高' }
  assert.deepEqual(validateValue(schema, good), [])
  assert.deepEqual(validateValue(schema, { ...good, score: null }), [])
  assert.match(validateValue(schema, { ...good, tags: ['a', 3] }).join('\n'), /\$\.tags\[1\] 应为字符串/)
  assert.match(validateValue(schema, { ...good, score: 1.5 }).join('\n'), /\$\.score 应为整数 或 null/)
  assert.match(validateValue(schema, { ...good, level: '极高' }).join('\n'), /enum/)
  assert.match(validateValue(schema, { ...good, extra: 1 }).join('\n'), /\$\.extra 不是 Schema 中定义的字段/)
  assert.match(validateValue(schema, { title: '标题', tags: [], score: 1 }).join('\n'), /\$\.level 缺少必填字段/)
  assert.deepEqual(validateValue(schema, { ...good, score: null, level: '低' }), [])
})
