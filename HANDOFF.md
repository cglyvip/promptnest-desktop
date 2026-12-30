# PromptNest 0.7.0 开发交接

## 当前总目标与验收标准

在 Windows 软件内完成普通文字、图片理解与识字、多轮追问、文字转生图或视频、图片编辑、首帧视频、播放导出、取帧理解和续拍；同类型可保存多套模型配置。通过标准是四种文字协议的认证和请求正确、上下文与原图位置保持一致、旧配置可迁移、密钥独立加密保存、理解图片不进入历史字节，并通过单元测试、真实 Electron 隔离流程、Windows 打包及发行物一致性检查。

## 已完成改动清单

- `src/providers.mjs`、`desktop/inference.mjs`：保留 Chat Completions、Responses，增加 Anthropic Messages、Gemini generateContent；支持图文多轮、温度和输出上限、原生认证头、模型列表分页及完整响应判定。附件最多四张，每张 8 MiB、合计 20 MiB，按原用户消息索引注入，历史仅保存元信息。
- `desktop/credentials.mjs`：新增命名配置表与 `presetList/savePreset/usePreset/removePreset`；旧接口一次迁移，各套配置独立加密保存，切换刷新 revision，保护 Agnes 凭证引用。
- `desktop/generation.mjs`、`desktop/main.cjs`、`desktop/preload.cjs`：桥接预设与理解图片；进行中的任务禁止配置变更，公共接口不返回加密密钥。
- `src/ModelSettings.jsx`、`src/credential-settings.css`：多套配置的保存、切换、删除与四种文字协议设置。
- `src/Vision.jsx`：多图选择、预览、识字及生图词快捷指令、系统指令、追问编辑器。大图缩至最长边 2048 像素，图片只在当前创作窗口内保留。
- `src/Generation.jsx`、`src/generation.css`：顶部模型切换、文字参数、带原图追问、结果图片理解与改图、视频取帧理解；修复部分补图转纯文字仍带图、跨图片协议遗留尺寸的问题。
- `tests/vision.test.mjs`、`tests/model-presets.test.mjs`、`tests/generation.test.mjs`：协议、附件边界、预设隔离、生命周期及重启验证。
- `tests/creative-workflow.mjs`：真实桌面全流程，支持开发版和打包版，包括两个 UI 回归及窄窗口布局。
- `package.json`、`package-lock.json`：版本 0.7.0，增加 `test:workflow`；`README.md` 和 `PLAN.md` 更新使用说明和验收范围。

## 已运行验证与真实结果

- `npm test`：83 项全部通过，0 失败、0 跳过。
- `npm run build`：通过；lucide-react 的 use client 提示不阻断构建。
- `npm run test:models`：原有真实 Electron 模型回归八组 PASS。
- `npm run test:workflow`：开发版完整链路与两个新增 UI 回归通过。
- 设置 `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe` 后执行 `npm run test:workflow`：0.7.0 打包版通过；960×640 下双图文字创作页和模型设置页无横向溢出。
- `npm run package:win`：通过，生成 `release/PromptNest-Setup-0.7.0-x64.exe`、`release/PromptNest-Portable-0.7.0-x64.exe`。未配置代码签名证书，构建跳过签名。
- `npm run test:release`：通过；app.asar 两份运行清单及 27 个文件匹配源码和构建产物，Setup 和 Portable 解包后的 22 个文件分别逐字节匹配运行版，文件集合一致。
- 测试全部使用本机 TLS、隔离资料库、随机测试凭据、合成 PNG 和 H.264 MP4。没有调用真实模型、使用用户真实密钥或修改用户原有资料库；理解图片内容不进入历史与资料库备份，公共接口不返回凭据。
- 截图位于 `test-results/creative-workflow.png`、`creative-workflow-compose-narrow.png`、`creative-workflow-settings-narrow.png`。测试产物与 release 均未纳入 Git。

## 未完成事项与下一步第一条指令

1. 本次软件功能、隔离验收和 Windows 测试包已完成。继续开发先执行 `git status --short --branch`，核对状态后处理新需求。用户已授权此项目后续直接提交并推送 GitHub；推送后实时核对远端提交，不用交接文档中的旧哈希判断同步状态。
2. 真实服务商的模型效果、费用、账户额度与公网兼容性尚未验证。需要时由用户在软件内填写其选择的接口，核对一次文字 / 看图、生图和短视频流程；不要把真实 key 写进代码、测试、日志或交接文件。
3. 发行物为本地未签名测试包，本轮没有上传 GitHub Release。正式签名和发行按对应目标另行准备。

## 关键约束与已排雷结论

- 普通文字和看图共用文本入口，实际视觉能力取决于所选模型；支持某种协议不代表所有模型都能看图。
- 关闭创作窗口后理解图片需重新选择。历史补过部分图片后选择「以纯文字继续」，也必须清除已补图片。
- 附件 messageIndex 指向原用户消息，追问不能把旧图重新挂到新消息。每次最多 32 条消息、合计 12 万字。
- Images 使用像素尺寸，Agnes Image 使用 1K–4K；切换、重新编辑历史、继续改图需清理不兼容参数。
- Agnes 国内 / 国际站和图片 / 视频轮换池保持隔离。只对明确 HTTP 401 或 429 有限轮换；已有任务固定原 key，超时和不明响应不重新提交。
- 仓库级 Git 代理使用现有 Windows 本机代理，未修改全局 Git 配置。Node.js 要求 >=22.13，本机 npm 工具位于 `E:/AI-code/DevEco Studio/tools/node`，运行前可加入当前终端 PATH。
