import { blankContent } from './domain.mjs'

const definitions = [
  {
    id: 'example-image-city', typeId: 'image', title: '电影感城市街拍',
    description: '以街景、光线和画面比例为变量，快速调整胶片风格的城市照片。',
    model: 'Midjourney / FLUX', folder: '视觉创作', tags: ['摄影', '电影感'], favorite: true,
    content: '一位{{人物}}站在{{地点}}的街角。{{时间与光线}}，35mm 胶片，低机位取景。保留街景中的自然人流，主体清晰，远景带有层次。使用{{色调}}，环境光柔和。',
    fields: { negative: '过度锐化，多余手指，扭曲文字', ratio: '{{画幅比例}}', style: '纪实街拍、青橙对比' },
    variables: { 人物: '穿深色风衣的行人', 地点: '雨后的东京街道', 时间与光线: '蓝调时刻，橱窗灯倒映在路面', 色调: '青橙对比', 画幅比例: '16:9' },
  },
  {
    id: 'example-video-product', typeId: 'video', title: '产品广告短片分镜',
    description: '用三个连续镜头展示产品外观、细节和最终定格画面。',
    model: '可灵 / Runway', folder: '视觉创作', tags: ['广告', '分镜'], favorite: true,
    content: '以{{产品}}为主体，制作一段{{时长}}的产品短片。背景使用{{背景材质}}，灯光勾勒外轮廓。镜头运动平滑，产品形状在每帧保持一致。',
    fields: { shots: '0–2 秒，产品滑入画面。\n2–6 秒，绕产品缓慢移动，展示细节。\n6–8 秒，镜头停稳，保留产品正面。', camera: '低速环绕 / 微距', duration: '{{时长}}', ratio: '16:9', negative: '画面闪烁、边缘抖动、变形文字' },
    variables: { 产品: '透明玻璃香水瓶', 时长: '8 秒', 背景材质: '深蓝色丝绸' },
  },
  {
    id: 'example-text-summary', typeId: 'text', title: '长文提炼与行动清单',
    description: '将会议记录或研究材料整理成摘要、关键观点和后续行动。',
    model: 'ChatGPT / Claude', folder: '知识整理', tags: ['总结', '会议'], format: 'chat',
    messages: [{ role: 'system', content: '你是一名严谨的编辑。区分原文事实、推断和待核实的信息。' }, { role: 'user', content: '请为{{目标读者}}整理下面的材料。输出一句话摘要、{{重点数}}个要点，以及带负责人的行动清单。\n\n{{原文}}' }],
    variables: { 目标读者: '项目成员', 重点数: '5' },
  },
  {
    id: 'example-code-review', typeId: 'code', title: '代码审查助手',
    description: '按严重程度整理问题，要求说明触发条件、影响和修复建议。',
    folder: '开发工作', tags: ['工程', '审查'],
    content: '请审查以下{{语言}}代码。指出正确性和可维护性问题。按影响排列，每条说明位置、触发条件和建议修复方式。\n\n{{代码}}',
    fields: { language: '{{语言}}', constraints: '标出需要进一步验证的假设，避免改变现有接口。' },
    variables: { 语言: 'TypeScript' },
  },
  {
    id: 'example-audio-mood', typeId: 'audio', title: '氛围音乐生成描述',
    description: '记录原创配乐的情绪、节奏与配器，可换用不同工具。', tags: ['音乐', '配乐'],
    content: '为{{场景}}描述一段原创纯音乐。整体温暖平静，节奏舒缓，由电钢琴和轻打击乐构成。主旋律留有呼吸空间，结尾自然收束。',
    fields: { style: 'Lo-fi，温暖、专注', duration: '30 秒', instruments: '电钢琴、轻打击乐，约 82 BPM' },
    variables: { 场景: '深夜阅读' },
  },
  {
    id: 'example-marketing-social', typeId: 'marketing', title: '社交媒体内容矩阵',
    description: '为同一主题编写适合不同发布渠道的内容。', tags: ['品牌', '社媒'],
    content: '围绕{{主题}}，为小红书、公众号和短帖各写一份内容。分别给出标题、开头和行动号召，并使用统一的{{品牌语气}}。',
    fields: { audience: '对主题有初步了解的用户', channel: '小红书 / 公众号 / 短帖' },
    variables: { 主题: '个人知识管理', 品牌语气: '清晰、可信、具体' },
  },
  {
    id: 'example-custom-research', typeId: 'custom', title: '我的研究工作流',
    description: '用角色、任务、限制和验收条件记录个人工作流程。', tags: ['工作流', '研究'],
    content: '你是我的{{角色}}。请完成{{任务}}，遵守以下约束。\n{{约束}}\n最后按{{验收标准}}检查输出。',
    variables: { 角色: '研究助理', 任务: '比较三个备选方案', 约束: '只引用给定材料', 验收标准: '结论可以逐条复核' },
  },
]

export const EXAMPLES = definitions.map((item, index) => ({
  ...blankContent(item.typeId), kind: 'prompt', deletedAt: null, conflictOf: null, favorite: false, history: [],
  createdAt: new Date(Date.UTC(2026, 0, 9 - index)).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 0, 9 - index)).toISOString(),
  ...item,
}))

