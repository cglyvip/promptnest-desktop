import { blankContent, newId, savePrompt, interpolate, promptOutput, getType, BUILTIN_TYPES, variablesIn } from './domain.mjs'
import { RATIOS, isShotSnapshot, shotSnapshot, shotTextFields } from './shot-schema.mjs'
export { RATIOS, CAMERA_NAMES } from './shot-schema.mjs'

export const STAGES = ['首帧生图', '图生视频', '首尾帧续拍']
export const CAMERAS = {
  fixed: '机位锁定，焦距、地平线和构图保持不变',
  push: '沿镜头光轴缓慢推进，主体画面高度增加约 5%，始终对焦主体',
  pull: '沿原轴线缓慢后移，主体画面高度减小约 5%，保持视线高度',
  right: '相机向右小幅横移，前景相对背景向左产生轻微视差，保持主体在画面内',
  left: '相机向左小幅横移，前景相对背景向右产生轻微视差，保持主体在画面内',
  custom: '',
}
export const PRESETS = {
  portrait: {
    title: '雨夜车站 · 转头',
    subject: '一位成年女乘客，齐下巴的黑色短发，灰绿色风衣，左耳一枚银色圆耳钉',
    locks: '脸型、发际线、耳钉位置、风衣翻领和左肩的黑色背带',
    scene: '夜晚的露天站台，身后是深蓝色立柱，画面右后方有两盏虚化的暖色灯',
    layout: '平视中近景，胸口以上入画，人物在画面左侧三分线，右侧留出视线空间，双手在画外',
    light: '左前方柔和冷光照亮面部，右后方的暖光勾出发梢，皮肤保留自然纹理',
    look: '写实电影摄影，50 mm 视角，浅景深，焦点落在靠近镜头的眼睛',
    start: '身体朝向镜头，脸略偏右，双眼平视，嘴唇自然闭合，发梢垂在下颌旁',
    action: '视线先向画面右侧移动，头部顺势向右缓慢转动约 10 度，肩膀保持原位',
    end: '侧脸停在轻微右转的位置，视线落在右侧远处，双肩与首帧等高',
    ambient: '右侧两缕发梢被风轻轻带起后落下，远处灯光亮度稳定',
    nextAction: '延续向右的视线，目光缓缓下移，下巴随之微微降低',
    nextEnd: '头部仍略朝右，目光停在右下方，耳钉和肩带完整可见',
    negative: '双重五官，耳饰重复，眼睛错位，头顶裁切，塑料皮肤，画面文字，水印',
    videoNegative: '身份漂移，脸部拉伸，口型乱动，耳饰跳位，头发穿过面部，背景闪烁，突然变焦，跳切',
  },
  product: {
    title: '香水静物 · 光影',
    subject: '一只无字透明方形香水瓶，圆角厚底，淡琥珀色液体，银色圆柱瓶盖',
    locks: '瓶盖直径、方瓶轮廓、厚底折射边缘、液面高度和底部接触阴影',
    scene: '瓶子置于哑光深灰石台上，背景是连续的暖灰色弧面',
    layout: '正面平视，瓶子居中，高度约占画面三分之二，顶部和底部完整留白',
    light: '左上方大面积柔光，右侧窄条反光板勾出玻璃边缘，暗部可见材质',
    look: '商业静物摄影，85 mm 视角，玻璃边缘清晰，金属高光柔和不过曝',
    start: '瓶身正面朝向镜头，细窄的白色反射位于玻璃左边缘',
    action: '柔和的条形反光沿瓶身从左缘向中央缓慢扫过，瓶子和台面都保持静止',
    end: '条形高光落在瓶身中央略偏左的位置，瓶盖与液面保持水平',
    ambient: '台面倒影同步出现细微亮度变化',
    nextAction: '承接同一条高光，以相同速度继续向瓶身右边缘滑动并逐渐减弱',
    nextEnd: '高光停在右侧轮廓边缘，正面透亮，瓶底倒影自然收住',
    negative: '重复瓶身，瓶口歪斜，多余文字，玻璃断裂，液面倾斜，瓶底悬空，强烈过曝',
    videoNegative: '瓶身软化，瓶盖漂移，液面跳动，玻璃纹理游走，反射闪烁，画面抖动，跳切',
    ratio: '3:4',
  },
  landscape: {
    title: '清晨山谷 · 云雾',
    subject: '远处两重青灰色山脊，近处右下角一棵向左倾斜的松树',
    locks: '山峰轮廓、松树枝干形状、山脊层次与地平线高度',
    scene: '清晨的山谷，一缕低雾横在山腰，谷底露出一段蜿蜒的河流',
    layout: '横向远景，山脊位于上三分线，左侧为雾气流动留出空间',
    light: '太阳位于画面左上方之外，低角度暖光擦过山尖，阴影呈淡蓝色',
    look: '自然纪录片摄影，35 mm 视角，远近层次清楚，空气透视柔和',
    start: '雾带前端在右侧松树下方，河流弯道清晰可见',
    action: '薄雾沿山谷从画面右侧匀速向左漂移，前端越过画面中心',
    end: '雾带前端刚好抵达中央山坳，右侧松树轮廓清楚',
    ambient: '近处松针轻颤，远山静止',
    nextAction: '雾带按原速度继续向左滑行，逐渐让出河流弯道',
    nextEnd: '雾带前端位于画面左三分线，河流在右侧重新显露',
    negative: '山体重复，天空断层，边缘过锐，饱和度过高，水印',
    videoNegative: '山体形变，松树位置跳变，曝光抽动，雾气倒流，突然切景，地平线倾斜',
    ratio: '16:9',
  },
  blank: { title: '新镜头' },
}

export function makeShot(template = 'portrait') {
  return {
    id: newId(), series: newId(), number: 1, template, stage: 0,
    subject: '', locks: '', scene: '', layout: '', light: '', look: '', start: '', action: '', end: '', ambient: '',
    nextAction: '', nextEnd: '', negative: '', videoNegative: '', ratio: '9:16', duration: '5', camera: 'fixed',
    customCamera: '', incoming: '', first: null, last: null, imageModel: '', videoModel: '', notes: '',
    firstPrice: '', clipPrice: '', images: '1', clips: '1', cap: '', archived: {}, ...PRESETS[template],
  }
}

export function frameRatio({ width, height }) {
  const aspect = width / height
  const distance = ratio => {
    const [w, h] = ratio.split(':').map(Number)
    return Math.abs(Math.log(aspect / (w / h)))
  }
  return RATIOS.reduce((best, ratio) => distance(ratio) < distance(best) ? ratio : best)
}

export function nextShot(previous, number) {
  const { nextAction, nextEnd, end, last } = previous
  return {
    ...previous, id: newId(), number, stage: 2, first: previous.stage === 2 ? last : null, last: null, start: end,
    plannedFirst: previous.stage === 2 ? last?.hash : null,
    action: nextAction, end: nextEnd, nextAction: '', nextEnd: '', notes: '', archived: {},
    incoming: previous.action ? '保持上一段的光向和视线轴，顺接前一动作的速度与方向' : '',
  }
}

export function validSeconds(duration) {
  const seconds = Number(duration)
  return Number.isFinite(seconds) && seconds >= 1 && seconds <= 120
}

const compact = values => values.map(v => v?.trim()).filter(Boolean)
const sentence = value => /[。！？.!?]$/.test(value) ? value : value + '。'
const paragraph = values => compact(values).map(sentence).join('')
const timeLabel = seconds => String(Math.round(seconds * 10) / 10)
const axis = shot => shot.camera === 'custom' ? shot.customCamera : CAMERAS[shot.camera]

export function compose(shot) {
  const { subject, locks, scene, layout, light, look, start, action, end, ambient, stage, ratio } = shot
  const camera = axis(shot)
  const duration = Number(shot.duration)
  const a = timeLabel(duration * 0.15)
  const b = timeLabel(duration * 0.85)
  const timed = validSeconds(shot.duration)
  const lead = stage === 2 ? '把上传的首帧和尾帧作为同一连续镜头的起点和终点' : '从上传图片的原始构图与姿态起动'
  const cameraLine = camera && '镜头运动：' + camera
  const anchor = locks && '全程保持' + locks + '一致'
  const identity = subject && '主体为' + subject
  const target = [
    paragraph(['以首帧图像为参照，制作同一镜头的结束静帧', identity, anchor]),
    paragraph([end && '结束状态：' + end, stage !== 0 && shot.camera !== 'fixed' && camera ? '按以下运镜预留终点视角：' + camera : layout]),
    paragraph([scene, light, look, '沿用首帧画幅 ' + ratio + '，只呈现动作结束时的单幅画面']),
  ].filter(Boolean).join('\n')
  const phase = (from, to, title) => timed ? from + '–' + to + ' 秒' : title
  const image = [
    paragraph([subject, start]), paragraph([scene, layout]), paragraph([light, look]),
    paragraph([locks && '清晰呈现' + locks, '画幅 ' + ratio + '，单幅静态画面']),
  ].filter(Boolean).join('\n')
  const motion = [
    paragraph([lead, stage === 2 ? shot.incoming : '', anchor, '保持原有场景、光线方向、色温和画幅 ' + ratio]),
    paragraph([phase('0', a, '起始') + '：' + (start || '保持起始构图')]),
    paragraph([phase(a, b, '过渡') + '：' + (action || '【待填写主要动作】'), ambient]),
    paragraph([phase(b, timeLabel(duration), '收尾') + '：' + (end || '平稳收束动作'),
      stage === 2 ? '沿连续的运动轨迹自然抵达指定尾帧，最后一帧对齐主体位置、大小和姿态' : '结束时主体轮廓清楚，保留可衔接的画面']),
    paragraph([cameraLine, '全段使用一个连续镜头，速度平顺，背景结构稳定']),
  ].join('\n')
  return { positive: stage === 0 ? image : motion, negative: stage === 0 ? shot.negative : shot.videoNegative, target, camera }
}

export function estimate(shot) {
  const parse = value => String(value ?? '').trim() === '' ? null : Number(value)
  const entries = [[shot.firstPrice, shot.images], [shot.clipPrice, shot.clips]]
  const totals = entries.map(([price, count]) => {
    const p = parse(price)
    const n = parse(count)
    if (!Number.isSafeInteger(n) || n < 0 || n > 10000) return null
    if (n === 0) return 0
    return p !== null && Number.isFinite(p) && p >= 0 && p <= 1e9 ? p * n : null
  })
  const cap = parse(shot.cap)
  const total = totals.includes(null) ? null : Math.round((totals[0] + totals[1]) * 10000) / 10000
  return { total, exceeded: total !== null && Number.isFinite(cap) && cap >= 0 && total > cap }
}

export function inspectShot(shot, mode = 'positive') {
  const { first, last, stage, ratio, start, end, action } = shot
  const video = stage > 0 && mode !== 'target'
  const errors = []
  const notes = []
  const output = compose(shot)
  const required = video
    ? [['首帧状态', start], ['主要动作', action], ['结束状态', end], ['运镜', output.camera]]
    : [['主体', shot.subject], ['场景', shot.scene], ['构图', shot.layout], ['光线', shot.light], mode === 'target' ? ['结束状态', end] : ['首帧状态', start]]
  const missing = required.filter(([, value]) => !value?.trim()).map(([name]) => name)
  if (missing.length) errors.push('补全' + missing.join('、') + '。')
  if (!shot.locks.trim()) notes.push('写明不能变化的细节，例如耳饰位置、服装或产品轮廓。')
  if (video && stage === 2 && first && first.hash === shot.plannedFirst) notes.push('首帧沿用了上一段的目标图。请与实际成片末帧对照，有差异时从成片重新取帧。')
  if (video && !validSeconds(shot.duration)) errors.push('时长应在 1 到 120 秒之间。')
  if (video && stage === 2 && !shot.incoming.trim()) notes.push('补充上一段结束时的运动方向和速度，避免接缝突然变向。')
  if (video && start.trim() && start.trim() === end.trim()) notes.push('首尾状态相同。如需循环，请确认中间的动作能自然回到起点。')
  if (stage > 0) {
    if (!first) notes.push('尚未选首帧。生成前核对实际上传的图片，检查主体、手部和构图。')
    if (stage === 2 && video && !last) notes.push('尚未选目标尾帧。续拍时需在生成工具里同时指定两张图。')
    const [w, h] = ratio.split(':').map(Number)
    const mismatch = frame => Math.abs((frame.width / frame.height) / (w / h) - 1) > 0.015
    if (first && mismatch(first)) errors.push('首帧比例与 ' + ratio + ' 不符，请调整画幅或换图，避免裁切。')
    if (video && stage === 2 && last && mismatch(last)) errors.push('尾帧比例与 ' + ratio + ' 不符，请统一画幅。')
    if (video && stage === 2 && first && last) {
      if (first.hash === last.hash) notes.push('两帧画面完全相同。除非制作循环，否则请换一张有动作变化的尾帧。')
      if (first.width !== last.width || first.height !== last.height) notes.push('首尾帧像素尺寸不同，请确认导入后主体比例和构图对齐。')
    }
  }
  const positive = mode === 'target' ? output.target : output.positive
  const negative = mode === 'target' ? shot.negative : output.negative
  if (/\{\{|\}\}|待填写|待补充/.test(positive + negative)) errors.push('提示词中还留有变量或待填内容。')
  const ratios = [...positive.matchAll(/\b(\d{1,2})\s*[:：]\s*(\d{1,2})\b/g)]
  if (ratios.some(match => RATIOS.includes(match[1] + ':' + match[2]) && match[1] + ':' + match[2] !== ratio)) {
    errors.push('正文与设置出现不同的画幅，请核对。')
  }
  if (video) {
    const directions = action + ' ' + shot.ambient + ' ' + output.camera
    if (/固定机位|锁定机位|机位锁定|镜头不动/.test(directions) && /推近|拉远|推进|镜头环绕|横移|摇镜|变焦/.test(directions)) {
      notes.push('同时写了固定镜头和移动镜头，请只保留一种运镜要求。')
    }
    if (/转场|切到|切换镜头|跳切|换景|切镜/.test(action)) notes.push('这个镜头含切换场景的指令。建议拆成两段，再逐段确认。')
    if ((action.match(/然后|随后|接着|紧接着|再来|最后/g) ?? []).length >= 2) notes.push('一段里有多个动作。可先完成一个动作，再续拍下一个。')
    if (/\d+(\.\d+)?\s*秒/.test(action)) notes.push('动作描述内含秒数，请核对是否与自动分段重复或冲突。')
    if (/向左|往左/.test(action) && /向右|往右/.test(action)) notes.push('动作同时出现向左和向右，检查是否意外反转。')
  }
  const repeated = compact(negative.split(/[,，、。；;\n]/)).filter(term => term.length >= 2 && positive.includes(term))
  if (repeated.length) notes.push('正向和负面都包含「' + repeated.slice(0, 3).join('、') + '」，检查是否互相抵消。')
  if (estimate(shot).exceeded) notes.push('计划用量已超过本次预算，请核对单价和数量。')
  return { errors, notes }
}

function libraryTitle(shot) {
  return (shot.title.trim() || '新镜头') + ' · 第' + shot.number + '段 · ' + STAGES[shot.stage]
}

function libraryOutput(shot) {
  const { positive, negative, camera } = compose(shot)
  const image = shot.stage === 0
  const fields = { ratio: shot.ratio }
  if (negative.trim()) fields.negative = negative
  if (image && shot.look.trim()) fields.style = shot.look
  if (!image) {
    if (validSeconds(shot.duration)) fields.duration = shot.duration + ' 秒'
    if (camera?.trim()) fields.camera = camera
  }
  return { content: positive, fields }
}

// When a plain-text editor changes the generated result, that text takes
// precedence. Never reconstruct an older shot over the user's actual edits.
export function canRefine(prompt) {
  if (prompt.format !== 'plain' || !isShotSnapshot(prompt.studio, prompt.typeId)) return false
  const { content, fields } = libraryOutput(prompt.studio)
  return prompt.content === content && Object.values(prompt.fields).filter(value => value.trim()).length === Object.keys(fields).length
    && Object.entries(fields).every(([key, value]) => prompt.fields[key] === value)
}

export function toLibrary(shot, previous, keepSettings = shot.keepSettings ?? true) {
  const image = shot.stage === 0
  const renamed = previous?.studio && previous.title !== libraryTitle(previous.studio)
  const input = {
    ...blankContent(image ? 'image' : 'video'), ...libraryOutput(shot),
    title: renamed ? previous.title : libraryTitle(shot),
    description: shot.notes, model: image ? shot.imageModel : shot.videoModel,
    folder: previous?.folder ?? '影像创作', tags: previous?.tags ?? [STAGES[shot.stage], '影像工作台'],
    ...(keepSettings ? { studio: shotSnapshot(shot) } : {}),
  }
  if (input.content.length > 30000) throw new Error('合成后的正文超过 30000 字，请缩短描述或拆分镜头。')
  if (keepSettings && !isShotSnapshot(input.studio, input.typeId)) {
    throw new Error('镜头设定中有字段超过长度限制，请缩短内容或取消勾选「保留镜头设定」。')
  }
  if (previous) {
    const names = new Set(variablesIn(input))
    input.variables = Object.fromEntries(Object.entries(previous.variables).filter(([key]) => names.has(key)))
  }
  return savePrompt(previous, input)
}

export function archiveRef(doc) {
  return { id: doc.id, at: doc.updatedAt, head: doc.history[0]?.id ?? null }
}

export function archiveChanged(ref, doc) {
  return !doc || doc.id !== ref.id || doc.updatedAt !== ref.at
    || (ref.head !== undefined && ref.head !== (doc.history[0]?.id ?? null))
}

function restoreShot(prompt, values) {
  const snapshot = prompt.studio
  const { version, ...settings } = shotSnapshot(snapshot)
  const shot = { ...makeShot('blank'), ...settings }
  shot.notes = prompt.description
  if (shot.stage === 0) shot.imageModel = prompt.model
  else shot.videoModel = prompt.model
  let substituted = false
  for (const key of Object.keys(shotTextFields(snapshot))) {
    shot[key] = interpolate(snapshot[key], values)
    if (shot[key] !== snapshot[key]) substituted = true
  }
  // A filled-in template becomes a separate draft, preserving its variables.
  if (!substituted) shot.archived[shot.stage] = archiveRef(prompt)
  const preset = Object.values(PRESETS).find(item => item.subject === shot.subject
    && item.action === shot.action && item.end === shot.end)
  if (preset) {
    shot.nextAction = preset.nextAction
    shot.nextEnd = preset.nextEnd
  }
  return shot
}

export function fromLibrary(prompt, values = prompt.variables) {
  if (canRefine(prompt)) return restoreShot(prompt, values)
  const draft = makeShot('blank')
  const type = getType(BUILTIN_TYPES, prompt.typeId)
  const render = text => interpolate(text ?? '', values)
  const duration = Number.parseFloat(render(prompt.fields.duration))
  const ratio = render(prompt.fields.ratio)
  draft.title = prompt.title.slice(0, 90)
  draft.ratio = RATIOS.includes(ratio) ? ratio : '9:16'
  const imported = promptOutput(prompt, type, values)
  if (prompt.typeId === 'image') {
    draft.subject = imported
    draft.imageModel = prompt.model
    draft.look = render(prompt.fields.style)
    draft.negative = render(prompt.fields.negative)
  } else {
    draft.stage = 1
    draft.action = [imported, render(prompt.fields.shots)].filter(Boolean).join('\n')
    draft.videoModel = prompt.model
    draft.videoNegative = render(prompt.fields.negative)
    if (duration > 0 && duration <= 120) draft.duration = String(duration)
    if (prompt.fields.camera) {
      draft.camera = 'custom'
      draft.customCamera = render(prompt.fields.camera)
    }
  }
  return draft
}

// Reuse only an unchanged local draft of the same saved stage. Local images,
// budgets and unsaved changes must never be transferred to a different shot.
export function matchingDraft(shots, restored, prompt) {
  // 0.2.0 linked a draft by id and time, without a snapshot or history id.
  // A matching original can be upgraded in place only on the source device.
  if (!prompt.studio && prompt.tags.includes('影像工作台') && !variablesIn(prompt).length) {
    return shots.find(item => {
      const ref = item.archived[item.stage]
      return ref && !Object.hasOwn(ref, 'head') && !archiveChanged(ref, prompt)
        && libraryTitle(item) === prompt.title && item.notes.trim() === prompt.description
        && (item.stage ? item.videoModel : item.imageModel) === prompt.model
        && canRefine({ ...prompt, studio: shotSnapshot(item) })
    })
  }
  const stage = restored.stage
  if (!restored.archived[stage]) return null
  const snapshot = JSON.stringify(shotSnapshot(restored))
  const model = stage === 0 ? 'imageModel' : 'videoModel'
  return shots.find(item => item.stage === stage && item.archived[stage]
    && !archiveChanged(item.archived[stage], prompt)
    && item.notes === restored.notes && item[model] === restored[model]
    && JSON.stringify(shotSnapshot(item)) === snapshot)
}
