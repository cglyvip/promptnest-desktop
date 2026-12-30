import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_ASSET_TAGS, editAssetTags, normalizeAssetTags, parseAssetTagText, toggleAssetTag,
} from '../src/asset-tags.mjs'

test('asset tags accept common Chinese separators, trim and deduplicate', () => {
  assert.deepEqual(parseAssetTagText(' 产品图，暖色、封面; 产品图\n夜景；'), ['产品图', '暖色', '封面', '夜景'])
  assert.deepEqual(parseAssetTagText('   '), [])
  assert.deepEqual(normalizeAssetTags([' 标签 ', '标签', '  ']), ['标签'])
})

test('asset tag text rejects control characters, overlong tags and too many tags', () => {
  assert.deepEqual(parseAssetTagText('好\n坏'), ['好', '坏'], 'newlines act as separators in the text editor')
  assert.throws(() => normalizeAssetTags(['好\n坏']), /单行/)
  assert.throws(() => parseAssetTagText('a'.repeat(49)), /48/)
  assert.throws(() => normalizeAssetTags(Array.from({ length: MAX_ASSET_TAGS + 1 }, (_, index) => 't' + index)), /24/)
  assert.throws(() => normalizeAssetTags('not-an-array'), /格式/)
  assert.throws(() => parseAssetTagText(null), /格式/)
  assert.equal(normalizeAssetTags(Array.from({ length: MAX_ASSET_TAGS }, (_, index) => 't' + index)).length, MAX_ASSET_TAGS)
})

test('asset tag editing adds, removes and keeps unrelated labels', () => {
  assert.deepEqual(editAssetTags(['暖色', '封面'], { add: ['产品图', '暖色'] }), ['暖色', '封面', '产品图'])
  assert.deepEqual(editAssetTags(['暖色', '封面', '产品图'], { remove: ['封面'] }), ['暖色', '产品图'])
  assert.deepEqual(editAssetTags(['暖色'], { add: ['封面'], remove: ['暖色'] }), ['封面'])
  assert.deepEqual(editAssetTags([], { add: [], remove: ['不存在'] }), [])
  const count = normalizeAssetTags(['1', '2', '3'])
  assert.deepEqual(toggleAssetTag(new Set(count), '2'), new Set(['1', '3']))
  assert.deepEqual(toggleAssetTag(new Set(['1']), '2'), new Set(['1', '2']))
})
