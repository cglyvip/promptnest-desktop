// Incremental readers for text streams. Only accepted text deltas leave this
// module; partial, malformed or unsupported output is always an explicit error.

const incomplete = '模型未返回完整文本，请检查输出限制、模型能力和内容。'
const unsupported = '模型返回了非文本内容，当前仅支持文字回答。'
const invalid = '服务返回了无法识别的流式内容。'
const interrupted = '流式响应在完成前结束。'

export class StreamTextError extends Error {
  constructor(message, terminal = false) {
    super(message)
    this.name = 'StreamTextError'
    this.terminal = terminal
  }
}

export function createSSEParser(dispatch) {
  let buffer = ''
  let data = []
  let event = ''
  function line(raw) {
    if (raw.endsWith('\r')) raw = raw.slice(0, -1)
    if (!raw) {
      if (data.length) dispatch({ event, data: data.join('\n') })
      data = []
      event = ''
      return
    }
    if (raw.startsWith(':')) return
    const colon = raw.indexOf(':')
    const field = colon < 0 ? raw : raw.slice(0, colon)
    let value = colon < 0 ? '' : raw.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
  }
  function drain(final) {
    while (buffer) {
      const match = /\r\n|\n|\r/.exec(buffer)
      if (!match) break
      if (match[0] === '\r' && match.index === buffer.length - 1 && !final) break
      const raw = buffer.slice(0, match.index)
      buffer = buffer.slice(match.index + match[0].length)
      line(raw)
    }
    if (final) {
      if (buffer) { line(buffer); buffer = '' }
      line('')
    }
  }
  return { feed(chunk) { buffer += chunk; drain(false) }, end() { drain(true) } }
}

function parse(data) {
  try { return JSON.parse(data) }
  catch { throw new StreamTextError('服务返回了无效的流式数据。') }
}

function chatReader(emit) {
  let text = ''
  let finished = false
  function push(value) { if (!value) return; text += value; emit(value) }
  return {
    event({ data }) {
      if (data === '[DONE]') return
      const payload = parse(data)
      if (payload?.error) throw new StreamTextError('服务未完成生成，请核对模型与账户记录。', true)
      const choice = Array.isArray(payload?.choices) ? payload.choices[0] : undefined
      if (!choice) return
      const delta = choice.delta
      if (delta?.refusal) throw new StreamTextError('模型拒绝了这次请求，未返回完整文本。', true)
      if (delta?.tool_calls?.length || delta?.function_call) throw new StreamTextError(unsupported, true)
      const content = delta?.content
      if (typeof content === 'string') push(content)
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (part?.type !== 'text' || typeof part.text !== 'string') throw new StreamTextError(invalid, true)
          push(part.text)
        }
      } else if (content != null) throw new StreamTextError(invalid, true)
      const reason = choice.finish_reason
      if (reason == null || reason === '') return
      if (reason === 'stop') finished = true
      else if (['tool_calls', 'function_call'].includes(reason)) throw new StreamTextError(unsupported, true)
      else throw new StreamTextError(incomplete, true)
    },
    finish() {
      if (!finished) throw new StreamTextError(interrupted)
      return text
    },
  }
}

function responsesReader(emit, complete) {
  let text = ''
  let completed = false
  function push(value) { text += value; if (value) emit(value) }
  return {
    event({ data }) {
      if (data === '[DONE]') return
      const payload = parse(data)
      const type = payload?.type
      if (typeof type !== 'string') throw new StreamTextError(invalid)
      if (type === 'response.output_text.delta') {
        if (typeof payload.delta !== 'string') throw new StreamTextError(invalid, true)
        push(payload.delta)
      } else if (type === 'response.completed') {
        try {
          if (complete) complete(payload.response)
          else if (typeof payload.response?.output_text !== 'string' || !payload.response.output_text.trim()) throw new Error(incomplete)
          completed = true
        } catch (error) {
          throw new StreamTextError(error instanceof Error && error.message ? error.message : incomplete, true)
        }
      } else if (['response.failed', 'response.incomplete', 'response.cancelled'].includes(type)) {
        throw new StreamTextError(incomplete, true)
      } else if (type === 'error') {
        throw new StreamTextError('服务未完成生成，请核对模型与账户记录。', true)
      } else if (type.startsWith('response.refusal.')) {
        throw new StreamTextError('模型拒绝了这次请求，未返回完整文本。', true)
      } else if (type === 'response.output_item.added') {
        const item = payload.item
        if (item?.type && !['message', 'reasoning'].includes(item.type)) throw new StreamTextError(unsupported, true)
      }
    },
    finish() {
      if (!completed) throw new StreamTextError(interrupted)
      return text
    },
  }
}

function anthropicReader(emit) {
  let text = ''
  let textBlocks = 0
  let separator = false
  let stop = null
  let finished = false
  function push(value) { if (!value) return; text += value; emit(value) }
  function add(value) { if (separator) { separator = false; push('\n') } push(value) }
  return {
    event({ data }) {
      const payload = parse(data)
      const type = payload?.type
      if (type === 'ping' || type === 'message_start') return
      if (type === 'content_block_start') {
        const block = payload.content_block
        if (!block) throw new StreamTextError(invalid, true)
        if (['tool_use', 'server_tool_use', 'web_search_tool_result'].includes(block.type)) throw new StreamTextError(unsupported, true)
        if (!['text', 'thinking', 'redacted_thinking'].includes(block.type)) throw new StreamTextError(invalid, true)
        if (block.type === 'text') {
          if (textBlocks > 0) separator = true
          textBlocks++
          if (typeof block.text === 'string' && block.text) add(block.text)
        }
        return
      }
      if (type === 'content_block_delta') {
        const delta = payload.delta
        if (delta?.type === 'text_delta') {
          if (typeof delta.text !== 'string') throw new StreamTextError(invalid, true)
          add(delta.text)
        } else if (['thinking_delta', 'signature_delta'].includes(delta?.type)) return
        else if (delta?.type === 'input_json_delta') throw new StreamTextError(unsupported, true)
        else throw new StreamTextError(invalid, true)
        return
      }
      if (type === 'content_block_stop') return
      if (type === 'message_delta') {
        if (payload.delta?.stop_reason) stop = payload.delta.stop_reason
        return
      }
      if (type === 'message_stop') { finished = true; return }
      if (type === 'error') throw new StreamTextError('服务未完成生成，请核对模型与账户记录。', true)
    },
    finish() {
      if (!finished) throw new StreamTextError(interrupted)
      if (!stop) throw new StreamTextError(incomplete, true)
      if (stop === 'end_turn' || stop === 'stop_sequence') return text
      if (stop === 'tool_use') throw new StreamTextError(unsupported, true)
      throw new StreamTextError(incomplete, true)
    },
  }
}

function geminiReader(emit) {
  let text = ''
  let stop = false
  function push(value) { if (!value) return; text += value; emit(value) }
  return {
    event({ data }) {
      if (data === '[DONE]') return
      const payload = parse(data)
      if (payload?.promptFeedback?.blockReason) throw new StreamTextError('模型的安全策略拦截了这次请求，未返回文本。', true)
      if (payload?.error) throw new StreamTextError('服务未完成生成，请核对模型与账户记录。', true)
      const candidate = payload?.candidates?.[0]
      if (!candidate) return
      if (candidate.safetyRatings?.some(rating => rating.blocked)) throw new StreamTextError(incomplete, true)
      if (candidate.finishReason) {
        if (candidate.finishReason !== 'STOP') throw new StreamTextError(incomplete, true)
        stop = true
      }
      const parts = candidate.content?.parts
      if (parts == null) return
      if (!Array.isArray(parts)) throw new StreamTextError(invalid, true)
      for (const part of parts) {
        if (part?.thought === true) continue
        if (typeof part?.text === 'string') push(part.text)
        else if (part?.functionCall || part?.inlineData || part?.executableCode) throw new StreamTextError(unsupported, true)
        else throw new StreamTextError(invalid, true)
      }
    },
    finish() {
      if (!stop) throw new StreamTextError(interrupted)
      return text
    },
  }
}

const readers = { chat: chatReader, responses: responsesReader, anthropic: anthropicReader, gemini: geminiReader }

export async function streamText(protocol, response, onDelta, { limitBytes = 4 * 1024 * 1024, complete } = {}) {
  const factory = readers[protocol]
  if (!factory) throw new Error('不支持的流式文本协议：' + protocol)
  const body = response.body
  if (!body) throw new StreamTextError('服务未返回流式内容。')
  const state = factory(onDelta, complete)
  const parser = createSSEParser(state.event)
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8')
  let bytes = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limitBytes) throw new StreamTextError('服务返回的内容超过 ' + Math.round(limitBytes / 1024 / 1024) + ' MB。')
      parser.feed(decoder.decode(value, { stream: true }))
    }
    parser.feed(decoder.decode())
    parser.end()
    const text = state.finish()
    if (!text || !text.trim()) throw new StreamTextError(incomplete, true)
    return text
  } finally {
    try { await reader.cancel() } catch {}
  }
}
