// Version 1 stores the editable text for the saved stage. Model and notes
// already live in the library record. Never serialize the local draft itself.
export const RATIOS = ['9:16', '16:9', '1:1', '3:4', '4:3', '2:3', '3:2', '21:9']
export const CAMERA_NAMES = { fixed: '固定机位', push: '缓慢推近', pull: '缓慢拉远', right: '向右横移', left: '向左横移', custom: '自定义运镜' }

const common = {
  subject: '主体与外观', locks: '全程保持一致', scene: '场景与空间关系',
  layout: '构图与留白', light: '光向与色温', look: '镜头与质感', start: '首帧状态',
  negative: '生图负面提示词',
}
const motion = {
  action: '主要动作', end: '结束状态', ambient: '环境微动', videoNegative: '视频负面提示词',
}
const limits = { subject: 30000, action: 30000, negative: 30000, videoNegative: 30000, look: 30000, customCamera: 30000 }

export function shotTextFields({ stage, camera }) {
  return {
    ...common,
    ...(stage > 0 ? motion : {}),
    ...(stage > 0 && camera === 'custom' ? { customCamera: '自定义运镜' } : {}),
    ...(stage === 2 ? { incoming: '与上一段的衔接' } : {}),
  }
}

export function shotSnapshot(shot) {
  const { stage, number, title, ratio, camera, duration, imageModel } = shot
  const snapshot = { version: 1, stage, number, title, ratio }
  if (stage > 0) Object.assign(snapshot, { camera, duration, imageModel })
  for (const key of Object.keys(shotTextFields(shot))) snapshot[key] = shot[key]
  return snapshot
}

export function isShotSnapshot(value, typeId) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1
    || ![0, 1, 2].includes(value.stage) || typeId !== (value.stage === 0 ? 'image' : 'video')
    || !Number.isSafeInteger(value.number) || value.number < 1 || value.number > 999999999
    || typeof value.title !== 'string' || value.title.length > 90 || !RATIOS.includes(value.ratio)) return false
  if (value.stage > 0 && (typeof value.camera !== 'string' || !Object.hasOwn(CAMERA_NAMES, value.camera)
    || typeof value.duration !== 'string' || value.duration.length > 64
    || (value.duration !== '' && (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.duration) || !Number.isFinite(Number(value.duration))))
    || typeof value.imageModel !== 'string' || value.imageModel.length > 140)) return false
  const allowed = shotSnapshot(value)
  return Object.keys(value).every(key => Object.hasOwn(allowed, key))
    && Object.keys(shotTextFields(value)).every(key => typeof value[key] === 'string' && value[key].length <= (limits[key] ?? 2500))
}
