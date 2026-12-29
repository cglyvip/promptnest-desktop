// Shared wire formats only. Credentials never enter drafts or library documents.
export const kinds = { text: '文本', image: '图片', video: '视频' }
export const providers = {
  chat: { kind: 'text', name: 'Chat Completions', path: '/chat/completions' },
  responses: { kind: 'text', name: 'Responses', path: '/responses' },
  images: { kind: 'image', name: 'Images · 生成 / 编辑', path: '/images/generations' },
  agnesImage: { kind: 'image', name: 'Agnes Image Flash', path: '/images/generations' },
  agnes: { kind: 'video', name: 'Agnes Video 2.5 Flash', path: '/videos' },
  videos: { kind: 'video', name: 'Videos · 首帧', path: '/videos' },
  ark: { kind: 'video', name: '火山方舟 · 首尾帧', path: '/contents/generations/tasks' },
  json: { kind: 'video', name: '通用 JSON · 首尾帧', path: '/videos' },
}
export const defaults = { text: 'chat', image: 'agnesImage', video: 'agnes' }
export function endpoint(config, first = false) {
  if (config.protocol === 'images' && first) return '/images/edits'
  return config.protocol === 'json' && config.path || providers[config.protocol].path
}
export function localService(url) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
}
export const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' }
