export const MAX_ASSET_TAGS = 24
export const MAX_ASSET_TAG_LENGTH = 48

const control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const separators = /[,，、;；\r\n]+/

export function normalizeAssetTags(values) {
  if (!Array.isArray(values)) throw new Error('素材标签格式无效。')
  const tags = []
  for (const value of values) {
    if (typeof value !== 'string') throw new Error('素材标签格式无效。')
    if (control.test(value)) throw new Error('每个标签须为 48 个字符以内的单行文字。')
    const tag = value.trim()
    if (!tag) continue
    if (tag.length > MAX_ASSET_TAG_LENGTH) throw new Error('每个标签须为 48 个字符以内的单行文字。')
    tags.push(tag)
  }
  const unique = [...new Set(tags)]
  if (unique.length > MAX_ASSET_TAGS) throw new Error('每条素材最多 24 个标签。')
  return unique
}

export function parseAssetTagText(value) {
  if (typeof value !== 'string') throw new Error('素材标签格式无效。')
  return normalizeAssetTags(value.split(separators))
}

export function newAssetTagName(value) {
  const [name] = normalizeAssetTags([value])
  if (!name) throw new Error('请填写新标签名。')
  if (separators.test(name)) throw new Error('一次只能填写一个标签名，请去掉分隔符。')
  return name
}

export function editAssetTags(current, change) {
  const remove = new Set(normalizeAssetTags(change?.remove ?? []))
  const add = normalizeAssetTags(change?.add ?? [])
  return normalizeAssetTags([...normalizeAssetTags(current).filter(tag => !remove.has(tag)), ...add])
}

export function toggleAssetTag(selected, id) {
  const next = new Set(selected)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}
