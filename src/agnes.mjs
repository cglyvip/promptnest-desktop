// Shared by Electron and the renderer. Do not place signed URLs in receipts.
// The two sites use independent credentials and must never share a key pool.
export const agnesSites = {
  com: { name: '国际站', base: 'https://apihub.agnes-ai.com/v1' },
  cn: { name: '国内站', base: 'https://api.agnes-ai.cn/v1' },
}
export const agnesImageModels = ['agnes-image-2.5-flash', 'agnes-image-2.1-flash']
// Agnes currently publishes this Flash video model as the free model. Keep the
// list explicit so another official free model can be added without changing
// the credential or request plumbing.
export const agnesVideoModels = ['agnes-video-2.5-flash']
export const flash = {
  base: agnesSites.com.base, model: 'agnes-video-2.5-flash',
  ratios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
  modes: { text: '文生视频', keyframe: '首尾帧', reference: '图片 / 音频参考' },
}
export function mediaLink(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\/[^/]/i.test(value) || /[\s\\#\x00-\x1f]/.test(value)) return false
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/\.$/, '')
    if (url.username || url.password || !host.includes('.') || /(?:^|\.)(?:local|localhost|internal|lan|home)$/i.test(host)) return false
    return !/^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.(?:0|168)|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89]|2(?:2[4-9]|[3-5]\d))\./.test(host)
  } catch { return false }
}

function ensure(value, error) {
  if (!value) throw new Error(error)
}
function integer(value) {
  return (typeof value === 'number' || typeof value === 'string' && /^-?\d+$/.test(value)) && Number.isSafeInteger(Number(value))
}
export function flashSpec(input, isFile) {
  const { mode = 'text', size, ratio = '', seed, first, last, images = [], audios = [], prompt } = input
  const seconds = input.seconds == null || input.seconds === '' ? 5 : input.seconds
  ensure(!size || size === '720P', 'Agnes Flash 仅支持 720P。')
  ensure(integer(seconds) && seconds >= 4 && seconds <= 12, 'Agnes Flash 请填写 4 至 12 秒的整数时长。')
  ensure(ratio === '' || flash.ratios.includes(ratio), 'Agnes Flash 不支持此画幅，请重新选择。')
  const hasSeed = seed != null && seed !== ''
  ensure(!hasSeed || integer(seed), '随机种子请填安全范围内的整数，或留空。')
  ensure(Object.hasOwn(flash.modes, mode) && typeof mode === 'string', '请选择生成模式。')
  ensure(Array.isArray(images) && images.length <= 5, '参考图片最多 5 张。')
  ensure(Array.isArray(audios) && audios.length <= 3, '参考音频最多 3 段。')
  ensure(input.videos == null, 'Flash 不支持参考视频。')
  const keyed = !!(first || last)
  const refs = !!(images.length || audios.length)
  if (mode === 'text') ensure(!keyed && !refs, '文生视频不能携带素材。')
  if (mode === 'keyframe') ensure(keyed && !refs, '请提供首帧、尾帧或两帧，不能混用参考素材。')
  if (mode === 'reference') ensure(!keyed && refs, '请添加参考图片或音频，不能混用首尾帧。')
  let localCount = 0
  function checkAsset(value, label, audio = false) {
    if (isFile(value, audio)) localCount++
    else ensure(mediaLink(value), label + '需要可公开访问的 HTTPS 直链或本机文件。')
  }
  if (first) checkAsset(first, '首帧')
  if (last) checkAsset(last, '尾帧')
  for (const [i, image] of images.entries()) checkAsset(image, '图片 ' + (i + 1))
  for (const [i, audio] of audios.entries()) checkAsset(audio, '音频 ' + (i + 1), true)
  for (const [, kind, num] of prompt.matchAll(/<(Picture|Audio|Video)\s+(\d+)>/gi)) {
    const count = { picture: images.length, audio: audios.length, video: 0 }[kind.toLowerCase()]
    ensure(+num >= 1 && +num <= count, '提示词中的 <' + kind + ' ' + num + '> 没有对应素材，请核对编号。')
  }
  return { mode, prompt, messages: null, size: '720P', seconds: Number(seconds), ratio: ratio || '16:9',
    ...(hasSeed ? { seed: Number(seed) } : {}), first: !!first, last: !!last, imageCount: images.length, audioCount: audios.length, localCount }
}
export function flashBody({ model = flash.model, prompt, size, mode, seconds, seed, ratio }, { first, last, images, audios } = {}) {
  const body = { model, prompt, size, mode, seconds: String(seconds), aspect_ratio: ratio, n: 1 }
  if (seed != null) body.seed = seed
  if (mode === 'keyframe') {
    if (first) body.first_frame = first
    if (last) body.last_frame = last
  }
  if (mode === 'reference') {
    if (images?.length) body.images = images
    if (audios?.length) body.audios = audios
  }
  return body
}
