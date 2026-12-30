import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSSEParser, streamText, StreamTextError } from '../desktop/text-stream.mjs'

function response(chunks, contentType = 'text/event-stream') {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
  return new Response(body, { headers: { 'Content-Type': contentType } })
}

test('SSE parser joins data lines, ignores comments and handles CRLF split across chunks', () => {
  const events = []
  const parser = createSSEParser(event => events.push(event))
  parser.feed(': keepalive\r')
  parser.feed('\n\r\nevent: custom\ndata: one\r')
  parser.feed('\ndata: two\n\n')
  parser.end()
  assert.deepEqual(events, [{ event: 'custom', data: 'one\ntwo' }])
})

test('SSE parser handles a trailing event without a final blank line', () => {
  const events = []
  const parser = createSSEParser(event => events.push(event))
  parser.feed('data: {"a":1}')
  parser.end()
  assert.deepEqual(events, [{ event: '', data: '{"a":1}' }])
})

for (const protocol of ['chat', 'responses', 'anthropic', 'gemini']) {
  test(protocol + ' streams incremental text and returns the complete validated text', async () => {
    const deltas = []
    const encoder = new TextEncoder()
    let body
    if (protocol === 'chat') {
      body = response(['data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，世界"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'])
    } else if (protocol === 'responses') {
      body = response([
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你好"}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"，世界"}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":"你好，世界"}]}]}}\n\n'])
    } else if (protocol === 'anthropic') {
      body = response([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"，世界"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'])
    } else {
      body = response([
        'data: {"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"内部"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"你好"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"，世界"}]},"finishReason":"STOP"}]}\n\n'])
    }
    const options = protocol === 'responses' ? {
      complete: value => {
        assert.equal(value.status, 'completed')
        return value.output[0].content[0].text
      },
    } : {}
    const text = await streamText(protocol, body, delta => deltas.push(delta), options)
    assert.equal(text, '你好，世界')
    assert.equal(deltas.join(''), '你好，世界')
    assert.ok(deltas.length >= 2, protocol + ' should expose multiple deltas')
  })
}

test('Chat rejects missing finish_reason, non-stop reasons and tool calls', async () => {
  const pieces = [
    'data: {"choices":[{"delta":{"content":"半截"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"半截"},"finish_reason":"length"}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0}]},"finish_reason":"tool_calls"}]}\n\n',
    'data: {"choices":[{"delta":{"refusal":"no"}}]}\n\n',
  ]
  for (const piece of pieces) {
    await assert.rejects(streamText('chat', response([piece]), () => {}), StreamTextError)
  }
  await assert.rejects(streamText('chat', response(['data: {not json}\n\n']), () => {}), /流式数据/)
  await assert.rejects(streamText('chat', response([]), () => {}), /完成前结束/)
})

test('Responses requires a completed event and never accepts failed or incomplete responses', async () => {
  for (const type of ['response.failed', 'response.incomplete', 'response.cancelled']) {
    const body = response(['event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"部分"}\n\n',
      'event: ' + type + '\ndata: {"type":"' + type + '"}\n\n'])
    await assert.rejects(streamText('responses', body, () => {}), StreamTextError)
  }
  const onlyDelta = response(['data: {"type":"response.output_text.delta","delta":"部分"}\n\n'])
  await assert.rejects(streamText('responses', onlyDelta, () => {}), /完成前结束/)
  const mismatch = response(['data: {"type":"response.completed","response":{"status":"completed","output_text":"另一段"}}\n\n'])
  await assert.rejects(streamText('responses', mismatch, () => {}, { complete: () => { throw new Error('模型未返回完整文本，请检查输出限制、模型能力和内容。') } }), /未返回完整/)
})

test('Anthropic joins separate text blocks with a newline and requires end_turn', async () => {
  const two = response([
    'data: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\n\n',
    'data: {"type":"content_block_stop"}\n\n',
    'data: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"B"}}\n\n',
    'data: {"type":"content_block_stop"}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
    'data: {"type":"message_stop"}\n\n'])
  assert.equal(await streamText('anthropic', two, () => {}), 'A\nB')
  const truncated = response([
    'data: {"type":"content_block_start","content_block":{"type":"text","text":""}}\n\n',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\n\n',
    'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\n',
    'data: {"type":"message_stop"}\n\n'])
  await assert.rejects(streamText('anthropic', truncated, () => {}), /未返回完整/)
  const toolUse = response([
    'data: {"type":"content_block_start","content_block":{"type":"tool_use","name":"x"}}\n\n'])
  await assert.rejects(streamText('anthropic', toolUse, () => {}), /非文本/)
})

test('Gemini skips thoughts and rejects blocked or non-STOP finishes', async () => {
  const blocked = response(['data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n'])
  await assert.rejects(streamText('gemini', blocked, () => {}), StreamTextError)
  const length = response(['data: {"candidates":[{"content":{"parts":[{"text":"a"}]},"finishReason":"MAX_TOKENS"}]}\n\n'])
  await assert.rejects(streamText('gemini', length, () => {}), /未返回完整/)
  const noFinish = response(['data: {"candidates":[{"content":{"parts":[{"text":"a"}]}}]}\n\n'])
  await assert.rejects(streamText('gemini', noFinish, () => {}), /完成前结束/)
  const tool = response(['data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"f"}}]},"finishReason":"STOP"}]}\n\n'])
  await assert.rejects(streamText('gemini', tool, () => {}), /非文本/)
})

test('streamText enforces the response byte limit and rejects an empty completion', async () => {
  const big = response(['data: {"choices":[{"delta":{"content":"' + 'a'.repeat(4096) + '"}}]}\n\n'])
  await assert.rejects(streamText('chat', big, () => {}, { limitBytes: 1024 }), /超过/)
  const empty = response(['data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'])
  await assert.rejects(streamText('chat', empty, () => {}), /未返回完整/)
})

test('Gemini streaming endpoint appends alt=sse and never mutates other routes', async () => {
  const { endpoint } = await import('../src/providers.mjs')
  assert.equal(endpoint({ protocol: 'gemini', model: 'gemini-2.5-pro' }, false, true), '/models/gemini-2.5-pro:streamGenerateContent?alt=sse')
  assert.equal(endpoint({ protocol: 'gemini', model: 'gemini-2.5-pro' }), '/models/gemini-2.5-pro:generateContent')
  assert.equal(endpoint({ protocol: 'chat' }, false, true), '/chat/completions')
  assert.equal(endpoint({ protocol: 'responses' }, false, true), '/responses')
  assert.equal(endpoint({ protocol: 'anthropic' }, false, true), '/messages')
  assert.equal(endpoint({ protocol: 'json', path: '/clips' }, false, true), '/clips')
})
