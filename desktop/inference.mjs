import { request } from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { endpoint, providers, localService } from '../src/providers.mjs'
import { agnesImageModels, agnesVideoModels, agnesSites, flash, flashSpec, flashBody, mediaLink } from '../src/agnes.mjs'
import { RATIOS } from '../src/shot-schema.mjs'
import { streamText, StreamTextError } from './text-stream.mjs'
import { checkSchema, validateValue } from '../src/json-schema.mjs'

const MiB = 1024 * 1024
export class ModelError extends Error {
  constructor(message, terminal = false, taskFailed = false, statusCode) {
    super(message)
    this.terminal = terminal
    this.taskFailed = taskFailed
    this.statusCode = statusCode
  }
}
function check(condition, message) {
  if (!condition) throw new ModelError(message)
}
function validModel(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 160 && !/[\s\x00-\x1F\x7F]/.test(id)
}
export function mediaExtension(value, audio) {
  check(value instanceof Uint8Array && value.length > 24, '素材文件为空或格式无效。')
  const header = Buffer.from(value.subarray(0, 12))
  if (!audio) {
    check(value.length <= 16 * MiB && header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', '图片须为 16 MB 内的 PNG。')
    return 'png'
  }
  check(value.length <= 32 * MiB, '音频请限制在 32 MB 以内。')
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8) === 'WAVE') return 'wav'
  if (header.toString('ascii', 0, 3) === 'ID3' || header[0] === 255 && (header[1] & 0xe6) === 0xe2) return 'mp3'
  throw new ModelError('本机参考音频仅支持 WAV 或 MP3。')
}
export function profile(input, saved, vault, connectionOnly = false) {
  const { protocol, kind } = input
  check(Object.hasOwn(providers, protocol) && providers[protocol].kind === kind, '请选择对应的接口协议。')
  const original = String(input.base ?? '').trim()
  let url
  try { url = new URL(original) } catch { throw new ModelError('请填写完整的 API 基础地址。') }
  check(original.length <= 512 && !/[?#\\@\s]/.test(original) && !url.username && !url.password &&
    (url.protocol === 'https:' || url.protocol === 'http:' && localService(url)),
  '基础地址请使用 HTTPS，不能包含账号、参数或片段。本机回环地址可用 HTTP。')
  const base = url.href.replace(/\/+$/, '')
  check(!Object.values(providers).some(p => base.endsWith(p.path)) && !base.endsWith('/images/edits'),
    '请填写基础地址，例如 https://example.com/v1，接口路径会自动添加。')
  const path = protocol === 'json' ? input.path?.trim() || '/videos' : ''
  check(!path || path.length <= 160 && /^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(path), '请填写以 / 开头的相对路径，例如 /videos。')
  const submittedModel = String(input.model ?? '').trim()
  const model = protocol === 'gemini' ? submittedModel.replace(/^models\//, '') : submittedModel
  check(validModel(model), '请填写服务商的模型 ID，不能包含空格。')
  if (protocol === 'gemini') check(/^[a-z0-9][a-z0-9_.-]*$/i.test(model), '请填写 Gemini 模型 ID，不含路径或查询参数。')
  const agnes = protocol === 'agnes' || protocol === 'agnesImage'
  if (agnes) {
    const site = Object.keys(agnesSites).find(name => agnesSites[name].base === base)
    check(site && (!input.site || input.site === site), '请选择与 Agnes 站点匹配的官方基础地址。')
    if (protocol === 'agnes') check(agnesVideoModels.includes(model), '请选择 Agnes 官方视频模型。')
    else check(agnesImageModels.includes(model), '请选择 Agnes 官方图片模型。')
  } else if (kind === 'video') {
    check(model !== flash.model || base !== flash.base, '请为该模型选择 Agnes Video 2.5 Flash 协议。')
  }
  if (connectionOnly) return { kind, protocol, base, path, model, ...(input.site ? { site: input.site } : {}) }
  const key = input.key?.trim()
  let encrypted
  if (input.anonymous) {
    check(localService(base), '仅允许本机服务免密。')
  } else if (key) {
    encrypted = encryptKey(key, vault)
  } else {
    check(saved?.encrypted && saved.base === base, '首次配置或更换基础地址后请填写 API 密钥。')
    encrypted = saved.encrypted
  }
  return { kind, protocol, base, path, model, encrypted, ...(input.site ? { site: input.site } : {}) }
}

export function publicConnection(input) {
  const { kind, protocol, base, path, model, site } = profile(input, null, {}, true)
  return { kind, protocol, base, model, ...(path ? { path } : {}), ...(site ? { site } : {}) }
}

export function encryptKey(value, vault) {
  const key = String(value ?? '').trim()
  check(/^[!-~]{1,4096}$/.test(key), '请填写 API 密钥本身，不含 Bearer 前缀或空格。')
  check(vault.isEncryptionAvailable(), '系统凭据保护不可用，未保存密钥。')
  return vault.encryptString(key).toString('base64')
}
export function prepare(config, input) {
  const { kind, protocol } = config
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (kind === 'text' && input.messages != null) check(Array.isArray(input.messages), '请填写有效消息列表。')
  const messages = kind === 'text' && input.messages != null ? input.messages.map(m => ({ role: m?.role, content: m?.content })) : null
  if (messages) {
    check(messages.length > 0 && messages.length <= 32 && messages.every(m =>
      ['system', 'user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim()) &&
      messages.some(m => m.role === 'user') &&
      messages.reduce((sum, m) => sum + m.content.length, 0) <= 120000, '请填写每条消息，包含用户消息，合计不超过 12 万字。')
  } else check(prompt && prompt.length <= 120000, '请填写生成内容，最多 12 万字。')
  const attachments = input.attachments ?? []
  check(Array.isArray(attachments) && attachments.length <= 4 && (kind === 'text' || attachments.length === 0),
    '仅文字和图片理解可携带附件，最多选择 4 张图片。')
  let textOptions = {}
  if (kind === 'text') {
    const chat = messages || [{ role: 'user', content: prompt }]
    if (['anthropic', 'gemini'].includes(protocol)) {
      const first = chat.findIndex(m => m.role !== 'system')
      check(chat[first]?.role === 'user' && !chat.slice(first).some(m => m.role === 'system') && chat.at(-1).role === 'user',
        '此协议的系统指令请放在开头，对话以用户消息开始和结束。')
    }
    const lastUser = chat.findLastIndex(m => m.role === 'user')
    let total = 0
    const metadata = attachments.map((item, i) => {
      const bytes = item?.bytes
      check(bytes instanceof Uint8Array && bytes.byteLength <= 8 * MiB, '每张理解图片请限制在 8 MB 以内。')
      const mime = imageMime(bytes)
      total += bytes.byteLength
      const messageIndex = item.messageIndex ?? lastUser
      check(Number.isSafeInteger(messageIndex) && chat[messageIndex]?.role === 'user', '理解图片只能关联到有效的用户消息。')
      const name = typeof item.name === 'string' ? item.name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 120) : ''
      return { name: name || '参考图 ' + (i + 1), messageIndex, mime, size: bytes.byteLength }
    })
    check(total <= 20 * MiB, '理解图片合计请限制在 20 MB 以内。')
    if (metadata.length) textOptions.attachments = metadata
    if (input.temperature != null && input.temperature !== '') {
      const value = Number(input.temperature)
      check(Number.isFinite(value) && value >= 0 && value <= (protocol === 'anthropic' ? 1 : 2),
        protocol === 'anthropic' ? 'Claude 温度请填 0 至 1，或留空。' : '温度请填 0 至 2，或留空。')
      textOptions.temperature = value
    }
    if (input.maxTokens != null && input.maxTokens !== '') {
      const value = Number(input.maxTokens)
      check(Number.isSafeInteger(value) && value >= 1 && value <= 65536, '最大输出 token 请填 1 至 65536 的整数，或留空。')
      textOptions.maxTokens = value
    }
    if (input.stream === true) textOptions.stream = true
    if (input.schema != null) {
      let schema
      try { schema = checkSchema(input.schema) }
      catch (error) { throw new ModelError(error.message) }
      textOptions.schema = schema
    }
  }
  if (protocol === 'agnes') {
    try {
      return flashSpec({ ...input, prompt }, (value, audio) => value instanceof Uint8Array && mediaExtension(value, audio))
    } catch (error) { throw new ModelError(error.message) }
  }
  const { first, last } = input
  for (const frame of [first, last]) {
    if (frame) check(kind !== 'text' && frame instanceof Uint8Array && frame.byteLength <= 16 * MiB &&
      Buffer.from(frame.subarray(0, 8)).toString('hex') === '89504e470d0a1a0a', '每张参考帧须为 16 MB 以内的 PNG。')
  }
  check(!last || first && ['ark', 'json'].includes(protocol), '此协议不支持尾帧，或尚未选择首帧。')
  const size = protocol === 'agnesImage' ? input.size?.trim().toUpperCase() || '1K' :
    (kind === 'image' || protocol === 'videos') ? input.size?.trim().toLowerCase() || '' : ''
  if (protocol === 'agnesImage') check(['1K', '2K', '3K', '4K'].includes(size), 'Agnes 图片尺寸请选择 1K、2K、3K 或 4K。')
  else check(!size || /^\d{2,5}x\d{2,5}$/.test(size) && size.split('x').every(v => v >= 64 && v <= 8192), '请填写有效尺寸，例如 1024x1024。')
  const hasDuration = kind === 'video' && input.seconds != null && input.seconds !== ''
  const seconds = hasDuration ? Number(input.seconds) : 0
  check(!hasDuration || Number.isInteger(seconds) && seconds >= 1 && seconds <= 120, '视频时长请填 1 至 120 的整数秒，或留空。')
  const ratio = protocol === 'agnesImage' ? input.ratio || '1:1' : ['ark', 'json'].includes(protocol) ? input.ratio || '' : ''
  check(!ratio || RATIOS.includes(ratio), '画幅不在支持范围内。')
  return { prompt: messages ? '' : prompt, messages, size, seconds, ratio, first: !!first, last: !!last, ...textOptions }
}
function imageMime(bytes) {
  check(bytes instanceof Uint8Array && bytes.byteLength > 24, '理解图片须为有效的 PNG、JPEG 或 WebP。')
  const header = Buffer.from(bytes.subarray(0, 12))
  if (header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (header.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  throw new ModelError('理解图片仅支持 PNG、JPEG 或 WebP。')
}
function textBody(config, spec, frames) {
  const { protocol, model } = config
  const chat = spec.messages || [{ role: 'user', content: spec.prompt }]
  const attachments = spec.attachments || []
  check(attachments.length === (frames?.attachments?.length || 0), '理解图片已失效，请重新选择图片后确认。')
  const images = attachments.map((info, i) => {
    const bytes = frames.attachments[i]?.bytes
    check(bytes?.byteLength === info.size && imageMime(bytes) === info.mime, '理解图片已变化，请重新选择图片后确认。')
    return { ...info, data: Buffer.from(bytes).toString('base64') }
  })
  const parts = (m, index) => {
    const media = images.filter(image => image.messageIndex === index)
    if (protocol === 'gemini') return [{ text: m.content }, ...media.map(image => ({ inlineData: { mimeType: image.mime, data: image.data } }))]
    if (protocol === 'anthropic') return [{ type: 'text', text: m.content }, ...media.map(image => ({
      type: 'image', source: { type: 'base64', media_type: image.mime, data: image.data },
    }))]
    if (!media.length) return m.content
    if (protocol === 'responses') return [{ type: 'input_text', text: m.content }, ...media.map(image => ({
      type: 'input_image', image_url: 'data:' + image.mime + ';base64,' + image.data,
    }))]
    return [{ type: 'text', text: m.content }, ...media.map(image => ({
      type: 'image_url', image_url: { url: 'data:' + image.mime + ';base64,' + image.data },
    }))]
  }
  if (protocol === 'gemini') {
    const body = { contents: chat.flatMap((m, i) => m.role === 'system' ? [] : [{ role: m.role === 'assistant' ? 'model' : 'user', parts: parts(m, i) }]) }
    const system = chat.filter(m => m.role === 'system').map(m => ({ text: m.content }))
    if (system.length) body.systemInstruction = { parts: system }
    if (spec.temperature != null || spec.maxTokens != null) {
      body.generationConfig = { ...(spec.temperature != null ? { temperature: spec.temperature } : {}),
        ...(spec.maxTokens != null ? { maxOutputTokens: spec.maxTokens } : {}) }
    }
    if (spec.schema) body.generationConfig = { ...body.generationConfig, responseMimeType: 'application/json', responseJsonSchema: spec.schema }
    return body
  }
  const messages = chat.map((m, i) => ({ role: m.role, content: parts(m, i) }))
  if (protocol === 'anthropic') {
    const body = { model, max_tokens: spec.maxTokens ?? 4096, messages: messages.filter(m => m.role !== 'system') }
    const system = chat.filter(m => m.role === 'system').map(m => m.content).join('\n\n')
    if (system) body.system = system
    if (spec.temperature != null) body.temperature = spec.temperature
    if (spec.schema) body.output_config = { format: { type: 'json_schema', schema: spec.schema } }
    if (spec.stream) body.stream = true
    return body
  }
  const body = protocol === 'responses' ? { model, input: messages, store: false } : { model, messages }
  if (spec.temperature != null) body.temperature = spec.temperature
  if (spec.maxTokens != null) body[protocol === 'responses' ? 'max_output_tokens' : 'max_completion_tokens'] = spec.maxTokens
  if (spec.schema) {
    if (protocol === 'responses') {
      body.text = { format: { type: 'json_schema', name: 'response', strict: true, schema: spec.schema } }
    } else body.response_format = { type: 'json_schema', json_schema: { name: 'response', strict: true, schema: spec.schema } }
  }
  if (spec.stream) body.stream = true
  return body
}
export function build(config, spec, frames = {}) {
  const { protocol, model } = config
  const { prompt, messages, size, seconds, ratio } = spec
  const data = { model, prompt }
  if (config.kind === 'text') return textBody(config, spec, frames)
  if (protocol === 'agnes') return flashBody({ ...spec, model }, frames)
  if (size) data.size = size
  const uri = bytes => 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
  if (protocol === 'agnesImage') {
    data.ratio = ratio
    data.return_base64 = true
    if (frames.first) data.extra_body = { image: [uri(frames.first)], response_format: 'b64_json' }
    return data
  }
  if (protocol === 'ark' || protocol === 'json') {
    if (seconds) data.duration = seconds
    if (ratio) data.ratio = ratio
    if (protocol === 'json') {
      if (frames.first) data.image = uri(frames.first)
      if (frames.last) data.last_frame = uri(frames.last)
    } else {
      delete data.prompt
      data.content = [{ type: 'text', text: prompt }]
      for (const key of ['first', 'last']) if (frames[key]) {
        data.content.push({ type: 'image_url', image_url: { url: uri(frames[key]) }, role: key + '_frame' })
      }
    }
    return data
  }

  if (protocol === 'images' || protocol === 'agnesImage') data.n = 1
  if (seconds) data.seconds = String(seconds)
  if (!frames.first && ['images', 'agnesImage'].includes(protocol)) return data
  const body = new FormData()
  for (const [key, value] of Object.entries(data)) body.append(key, String(value))
  if (frames.first) body.append(protocol === 'videos' ? 'input_reference' : 'image', new Blob([frames.first], { type: 'image/png' }), 'frame.png')
  return body
}

const messages = {
  400: '请核对模型、参数和参考图格式。', 401: '密钥无效或已过期。', 402: '请检查服务商账户余额。',
  403: '请检查模型权限或服务商限制。', 404: '请核对基础地址、协议、模型或任务编号。',
  413: '请求内容过大，请缩小参考帧或精简提示词。', 422: '模型不支持这些参数，请核对尺寸、时长与参考帧。',
  429: '达到限流或用量上限，请检查平台额度。',
}
async function accept(response, download = false) {
  if (response.ok) return response
  await response.body?.cancel()
  const code = response.status
  throw new ModelError((download ? '下载失败' : '接口请求失败') + '（HTTP ' + code + '）。' +
    (download ? '结果链接可能已过期。' : messages[code] || '请检查服务商状态。'), code >= 400 && code < 500 && code !== 408, false, code)
}
async function read(response, max) {
  const error = '服务返回的内容超过 ' + max / MiB + ' MB。'
  if (Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel()
    throw new ModelError(error)
  }
  check(response.body, '服务未返回内容。')
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    check(bytes <= max, error)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}
async function json(response, max = 4 * MiB) {
  const body = await read(response, max)
  try { return JSON.parse(body.toString('utf8')) }
  catch { throw new ModelError('服务未返回有效 JSON，请核对基础地址和协议。') }
}

// Public result URLs may point to separate storage. Never forward API
// credentials, including on redirects. Pin the vetted IP for this request.
export async function publicAsset(url, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const records = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  const record = records.find(({ address, family }) => family === 6
    ? /^[23][0-9a-f]{3}:/i.test(address)
    : !/^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.(?:0|168)|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89]|2(?:2[4-9]|[3-5]\d))\./.test(address))
  check(record, '不允许从服务返回的内网地址下载。')
  return new Promise((resolve, reject) => {
    const req = request(url, {
      signal, agent: false, family: record.family,
      lookup: (_host, _options, done) => done(null, record.address, record.family),
    }, res => {
      const status = res.statusCode
      if (status < 200 || [204, 205, 304].includes(status)) {
        res.resume()
        reject(new ModelError('下载结果为空。'))
      } else resolve(new Response(Readable.toWeb(res), { headers: res.headers, status }))
    })
    req.on('error', reject)
    req.end()
  })
}
async function mediaURL(link, config, signal, download) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    let url
    try { url = new URL(link) } catch { throw new ModelError('服务未返回有效下载地址。') }
    const loopback = localService(config.base) && new URL(config.base).origin === url.origin
    check(!url.username && !url.password && (url.protocol === 'https:' || loopback), '下载地址需要为 HTTPS。')
    const response = loopback ? await fetch(url, { redirect: 'manual', signal }) : await download(url, signal)
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      await response.body?.cancel()
      link = new URL(response.headers.get('location'), url).href
      continue
    }
    return accept(response, true)
  }
  throw new ModelError('下载链接跳转过多。')
}
function media(kind, bytes) {
  const tag = bytes.toString('ascii', 0, 4)
  let ext
  if (kind === 'image') {
    if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') ext = 'png'
    if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') ext = 'jpg'
    if (tag === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') ext = 'webp'
  } else {
    if (bytes.toString('ascii', 4, 8) === 'ftyp') ext = 'mp4'
    if (bytes.subarray(0, 4).toString('hex') === '1a45dfa3') ext = 'webm'
  }
  check(ext && bytes.length > 24, '返回内容不是支持的' + (kind === 'image' ? ' PNG、JPG 或 WebP 图片。' : ' MP4 或 WebM 视频。'))
  return { bytes, ext }
}
function textResult(protocol, data) {
  const incomplete = '模型未返回完整文本，请检查输出限制、模型能力和内容。'
  let text
  if (protocol === 'anthropic') {
    check(['end_turn', 'stop_sequence'].includes(data.stop_reason) && Array.isArray(data.content) &&
      data.content.every(part => ['text', 'thinking', 'redacted_thinking'].includes(part?.type)), incomplete)
    text = data.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
  } else if (protocol === 'gemini') {
    const candidate = data.candidates?.[0]
    const parts = candidate?.content?.parts
    check(!data.promptFeedback?.blockReason && candidate?.finishReason === 'STOP' && Array.isArray(parts) &&
      !candidate.safetyRatings?.some(rating => rating.blocked) &&
      parts.every(part => typeof part?.text === 'string' && !part.functionCall && !part.inlineData && !part.executableCode), incomplete)
    text = parts.filter(part => !part.thought).map(part => part.text).join('\n')
  } else if (protocol === 'responses') {
    check((!data.status || data.status === 'completed') && !data.incomplete_details &&
      (!data.output || Array.isArray(data.output) && data.output.every(item =>
        (!item.type || ['message', 'reasoning'].includes(item.type)) && (!item.status || item.status === 'completed') &&
        (!item.content || Array.isArray(item.content) && item.content.every(part => part?.type === 'output_text')))), incomplete)
    text = data.output_text ?? data.output?.flatMap(item => item.content?.map(part => part.text) ?? []).join('\n')
  } else {
    const choice = data.choices?.[0]
    const message = choice?.message
    check(message && (!choice.finish_reason || choice.finish_reason === 'stop') && !message.refusal &&
      !message.function_call && !message.tool_calls?.length, incomplete)
    text = Array.isArray(message.content) && message.content.every(part => part?.type === 'text' && typeof part.text === 'string')
      ? message.content.map(part => part.text).join('\n') : message.content
  }
  check(typeof text === 'string' && text.trim(), incomplete)
  return text
}

// Structured text is ordinary text plus a local contract. The raw model text
// is kept once it parses and fits the schema so records stay readable and
// copyable; a reply that is not valid JSON, or has missing/extra/wrongly typed
// fields, is a terminal failure and never a successful generation.
export function checkStructured(text, schema) {
  let value
  try { value = JSON.parse(text) }
  catch { throw new ModelError('模型回复不是有效的 JSON，未按结构化结果保存。', true) }
  const errors = validateValue(schema, value)
  if (errors.length) {
    throw new ModelError('模型回复不符合 JSON Schema：' + errors.slice(0, 3).join(' ') +
      (errors.length > 3 ? ' 等 ' + errors.length + ' 处。' : ''), true)
  }
  return text
}

export function client(config, vault, stop, download = publicAsset) {
  const { base, protocol, encrypted, kind } = config
  const headers = {}
  let key
  if (encrypted) {
    try { key = vault.decryptString(Buffer.from(encrypted, 'base64')) }
    catch { throw new ModelError('无法读取已保存的密钥，请重新填写。') }
    if (protocol === 'anthropic') headers['x-api-key'] = key
    else if (protocol === 'gemini') headers['x-goog-api-key'] = key
    else headers.Authorization = 'Bearer ' + key
  }
  if (protocol === 'anthropic') headers['anthropic-version'] = '2023-06-01'
  function call(path, signal, body) {
    const url = protocol === 'agnes' && path.startsWith('/agnesapi?') ? new URL(path, base).href : base + path
    const options = { headers: { ...headers }, signal, redirect: 'manual', method: body ? 'POST' : 'GET' }
    if (body instanceof FormData) options.body = body
    else if (body) {
      options.headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
    return fetch(url, options)
  }
  function timeout(ms) { return AbortSignal.any([stop, AbortSignal.timeout(ms)]) }
  return {
    async models() {
      const ids = new Set()
      const cursors = new Set()
      let path = '/models'
      const signal = timeout(20000)
      for (let page = 0; page < 10 && ids.size < 2000; page++) {
        const data = await json(await accept(await call(path, signal)))
        const entries = protocol === 'gemini' ? data?.models : data?.data
        check(Array.isArray(entries), '未收到模型列表。服务商可能不支持 GET /models，可手动填写。')
        for (const entry of entries) {
          if (protocol === 'gemini' && !entry?.supportedGenerationMethods?.includes('generateContent')) continue
          const id = protocol === 'gemini' ? entry?.name?.replace(/^models\//, '') : entry?.id
          if (validModel(id) && (!key || !id.includes(key))) ids.add(id)
          if (ids.size >= 2000) break
        }
        const cursor = protocol === 'gemini' ? data.nextPageToken : protocol === 'anthropic' && data.has_more ? data.last_id : ''
        if (typeof cursor !== 'string' || !cursor || cursor.length > 1024 || cursors.has(cursor) || key && cursor.includes(key)) break
        cursors.add(cursor)
        path = '/models?' + new URLSearchParams({ [protocol === 'gemini' ? 'pageToken' : 'after_id']: cursor })
      }
      return [...ids]
    },
    // Streaming text only. The complete text is still validated before it is
    // returned; deltas are an interface for display, never the final record.
    async stream(spec, frames, onDelta) {
      check(kind === 'text' && spec.stream === true, '当前请求不是流式文本任务。')
      const signal = timeout(300000)
      const response = await accept(await call(endpoint(config, spec.first, true), signal, build(config, spec, frames)))
      if (!/^text\/event-stream\b/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel()
        throw new ModelError('服务未返回流式响应，请确认该协议支持逐段输出，或取消「逐段显示回复」后重试。')
      }
      // Hold back only the suffix that is a prefix of the credential. That is
      // the smallest buffer that still guarantees a split credential can never
      // reach the renderer.
      let held = ''
      const emit = key ? delta => {
        held += delta
        if (held.includes(key)) throw new ModelError('返回内容异常，已停止保存。')
        let overlap = Math.min(held.length, key.length - 1)
        while (overlap > 0 && !key.startsWith(held.slice(-overlap))) overlap--
        const safe = held.length - overlap
        if (safe > 0) { onDelta(held.slice(0, safe)); held = held.slice(safe) }
      } : onDelta
      try {
        const text = await streamText(protocol, response, emit, {
          complete: protocol === 'responses' ? value => textResult('responses', value ?? {}) : undefined,
        })
        check(!key || !text.includes(key), '返回内容异常，已停止保存。')
        if (spec.schema) checkStructured(text, spec.schema)
        if (key && held) onDelta(held)
        return text
      } catch (error) {
        if (key && held && !held.includes(key)) onDelta(held)
        if (error instanceof StreamTextError) throw new ModelError(error.message, error.terminal)
        throw error
      }
    },
    async run(spec, frames, remote, remember, taskId) {
      const signal = timeout(remote ? 120000 : 300000)
      const path = endpoint(config, spec.first)
      const route = remote && protocol === 'agnes'
        ? '/agnesapi?' + new URLSearchParams({ video_id: remote, model_name: config.model })
        : remote ? path + '/' + encodeURIComponent(remote) : path
      const response = await accept(await call(route, signal, remote ? null : build(config, spec, frames)))
      const limit = kind === 'video' ? 128 * MiB : 32 * MiB
      if (protocol !== 'agnes' && kind !== 'text' && /^(image\/|video\/|application\/octet-stream)/i.test(response.headers.get('content-type'))) {
        return media(kind, await read(response, limit))
      }
      const data = await json(response, kind === 'image' ? 48 * MiB : 4 * MiB)
      check(data && (kind === 'video' || !data.error), '服务未完成生成，请核对模型与账户记录。')
      if (kind === 'text') {
        const text = textResult(protocol, data)
        check(!key || !text.includes(key), '返回内容异常，已停止保存。')
        if (spec.schema) checkStructured(text, spec.schema)
        return { text }
      }
      if (kind === 'image') {
        const image = data.data?.[0]
        check(image && (image.b64_json || image.url), '缺少 data[0].b64_json 或 data[0].url。')
        const bytes = image.b64_json ? Buffer.from(image.b64_json, 'base64') :
          await read(await mediaURL(image.url, config, signal, download), limit)
        check(bytes.length <= limit, '图片超过 32 MB。')
        return media(kind, bytes)
      }
      // Agnes reports the task id as "id" even when the polling key is a different video_id.
      const agnes = protocol === 'agnes'
      const item = !agnes && data.data && !Array.isArray(data.data) ? data.data : data
      const id = agnes ? data.video_id : item.id ?? item.task_id ?? data.id
      const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,239}$/.test(value) && (!key || !value.includes(key))
      const task = agnes && (data.task_id || data.id)
      if (agnes && remote && (id != null && id !== remote || taskId && task && taskId !== task)) {
        throw new ModelError('Agnes 视频或任务编号不匹配，已暂停下载。')
      }
      const status = String(item.status ?? data.status ?? '').toLowerCase()
      if (remote && id && id !== remote) throw new ModelError('任务编号不匹配，已暂停下载。')
      if (!remote && id) {
        check(validId(id), '任务编号无效，请到服务商检查。')
        remote = id
        remember(id, validId(task) ? task : undefined)
      }
      // A failed job can include both its ID and an error. Remember the ID
      // first. An API error without a final status can still be retried by GET.
      if (['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(status)) {
        throw new ModelError('视频任务失败、已取消或过期，请在服务商查看详情。', true, true)
      }
      check(!item.error && !data.error, '服务未完成生成，请核对模型与账户记录。')
      if (agnes) {
        check(remote, 'Agnes 未返回可查询的 video_id，请核对平台记录。')
        if (status === 'completed') {
          check(mediaLink(data.url) && (!key || !data.url.includes(key)), 'Agnes 已完成，但缺少有效的 HTTPS 成片地址。')
          return media('video', await read(await mediaURL(data.url, config, signal, download), limit))
        }
      }
      let result
      const url = item.content?.video_url || item.video_url || item.url || item.output?.url || data.data?.[0]?.url
      if (!agnes && url && (!status || ['completed', 'succeeded', 'success', 'done'].includes(status))) {
        result = await mediaURL(url, config, signal, download)
      } else {
        check(remote, '未收到视频任务编号或结果地址，请先核对平台记录。')
        if (['', 'pending', 'queued', 'running', 'in_progress', 'processing', 'submitted', 'waiting'].includes(status)) {
          const value = item.progress == null ? NaN : Number(item.progress)
          return { pending: true, progress: Number.isFinite(value) ? Math.min(99, Math.max(0, Math.floor(value))) : null }
        }
        check(protocol !== 'ark' && protocol !== 'agnes' && ['completed', 'succeeded', 'success', 'done'].includes(status), '视频状态或结果地址无法识别。')
        const contentPath = path + '/' + encodeURIComponent(remote) + '/content'
        result = await call(contentPath, signal)
        if (result.status >= 300 && result.status < 400 && result.headers.has('location')) {
          await result.body?.cancel()
          result = await mediaURL(new URL(result.headers.get('location'), base + contentPath).href, config, signal, download)
        } else await accept(result)
      }
      return media('video', await read(result, limit))
    },
  }
}

export function describe(error) {
  if (error instanceof ModelError) return error.message
  if (error.name === 'TimeoutError' || /TIMEOUT|TIMEDOUT/.test(error.cause?.code)) return '请求超时。'
  if (error.code === 'ERR_SQLITE_ERROR') return '本机记录写入失败，请检查磁盘空间。'
  return '连接或读取失败，请核对地址、网络及证书。'
}
