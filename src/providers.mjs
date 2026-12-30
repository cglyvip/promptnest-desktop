// Shared wire formats only. Credentials never enter drafts or library documents.
export const kinds = { text: '文本', image: '图片', video: '视频' }
export const providers = {
  chat: { kind: 'text', name: 'Chat Completions', path: '/chat/completions', vision: true },
  responses: { kind: 'text', name: 'Responses', path: '/responses', vision: true },
  anthropic: { kind: 'text', name: 'Anthropic Messages · Claude', path: '/messages', vision: true },
  gemini: { kind: 'text', name: 'Google Gemini · Generate Content', path: '/models', vision: true },
  images: { kind: 'image', name: 'Images · 生成 / 编辑', path: '/images/generations' },
  agnesImage: { kind: 'image', name: 'Agnes Image Flash', path: '/images/generations' },
  agnes: { kind: 'video', name: 'Agnes Video 2.5 Flash', path: '/videos' },
  videos: { kind: 'video', name: 'Videos · 首帧', path: '/videos' },
  ark: { kind: 'video', name: '火山方舟 · 首尾帧', path: '/contents/generations/tasks' },
  json: { kind: 'video', name: '通用 JSON · 首尾帧', path: '/videos' },
}
export const defaults = { text: 'chat', image: 'agnesImage', video: 'agnes' }
export const textProtocolInfo = {
  chat: { base: 'https://api.openai.com/v1', help: '适用于 OpenAI 及兼容接口；图片理解需选择支持视觉的模型。' },
  responses: { base: 'https://api.openai.com/v1', help: '使用 Responses；可发送文字与图片，关闭服务端响应存储。' },
  anthropic: { base: 'https://api.anthropic.com/v1', help: '使用 Claude Messages；程序发送 x-api-key 和 Anthropic 版本头。' },
  gemini: { base: 'https://generativelanguage.googleapis.com/v1beta', help: '使用 Gemini 原生接口；程序发送 x-goog-api-key，不在链接内携带密钥。' },
}
export function endpoint(config, first = false, stream = false) {
  if (config.protocol === 'images' && first) return '/images/edits'
  if (config.protocol === 'gemini') return '/models/' + encodeURIComponent(config.model) + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent')
  return config.protocol === 'json' && config.path || providers[config.protocol].path
}
export function localService(url) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
}
export const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' }
