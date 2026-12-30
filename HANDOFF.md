# PromptNest 0.7.1 开发交接

## 当前总目标与验收标准

在 Windows 软件内完成普通文字、图片理解与识字、多轮追问、文字转生图或视频、图片编辑、首帧视频、播放导出、取帧理解和续拍；同类型可保存多套模型配置。四种文字协议认证和请求正确，上下文与原图位置保持一致，旧配置可迁移，密钥独立加密保存，理解图片不进入历史字节。本轮补充标准：Agnes 取消旧 key 后直接输入新 key 并保存接口或命名配置，只使用新选择；单元测试、真实 Electron 隔离流程、Windows 打包及发行物一致性检查通过。

## 已完成改动清单

- 0.7.0 已完成功能继续保留：`src/providers.mjs`、`desktop/inference.mjs` 支持 Chat Completions、Responses、Anthropic Messages、Gemini generateContent，包含图文多轮、原生认证头、模型列表分页和完整响应判定。图片按原用户消息索引注入，历史仅保存元信息。
- `desktop/credentials.mjs`、`desktop/generation.mjs`、`desktop/main.cjs`、`desktop/preload.cjs` 提供命名配置、旧接口迁移、独立加密、任务期间配置保护及公共接口脱敏；`src/ModelSettings.jsx`、`src/credential-settings.css` 提供多套配置管理。
- `src/Vision.jsx`、`src/Generation.jsx`、`src/generation.css` 提供多图理解、追问、结果理解与改图、视频取帧理解、文字参数及跨图片协议尺寸清理。`tests/vision.test.mjs`、`tests/generation.test.mjs` 保留相关回归。
- 本轮修改 `desktop/credentials.mjs` 的 `store()`：以是否传入有效类型的 `credentialIds` / `credentialId` 判断是否继承旧池，显式空数组或空字符串不再回退旧池；省略选择字段继续兼容旧调用。
- 本轮修改 `tests/model-presets.test.mjs`：新增 6 项合成回归，覆盖 `save` / `savePreset` 的空数组、空字符串、新 key 请求选择、原配置独立保存及省略字段时继承旧池。
- 本轮修改 `tests/creative-workflow.mjs`：在完整创作链路上新增两个真实 UI 回归：全取消旧 key 后直接保存图片接口、全取消旧 key 后另存配置；核对复选框、配置池、切换与重启持久化，确认不额外发起模型请求。
- 本轮修改 `package.json`、`package-lock.json`，版本升至 0.7.1；`README.md`、`PLAN.md` 补充修复行为和验收范围；本文件记录最新结果。

## 已运行验证与真实结果

- 接手时工作区干净，本地 `main` 与 `git ls-remote origin refs/heads/main` 实时核对一致。
- 修复前的新增目标回归：`node --test tests/model-presets.test.mjs` 为 8/12 通过，4 项因旧凭证意外保留而失败（`2 !== 1`）；修复后 12/12 通过。此项使用内存 SQLite 和合成凭据。
- 修复后 `npm test`：89/89 通过，0 失败、0 跳过。日志 `test-results/0.7.1-unit.log`。
- `npm run test:models`：开发版原有八组 PASS。日志 `test-results/0.7.1-models.log`。
- `npm run test:workflow`：开发版完整链路、既有两个 UI 回归、960×640 布局及本轮两个 Agnes 回归均通过。日志 `test-results/0.7.1-workflow-dev.log`。
- `npm run package:win`：通过，包含本轮 `npm run build`。lucide-react 的 use client 提示不阻断构建；未配置代码签名证书，构建跳过签名。日志 `test-results/0.7.1-package.log`。
- 设置 `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe` 后执行 `npm run test:workflow`：0.7.1 打包版完整流程及全部 UI 回归通过。日志 `test-results/0.7.1-workflow-package.log`。
- `npm run test:release`：通过；app.asar 两份运行清单及 27 个文件匹配源码和构建产物，Setup 和 Portable 解包后的 22 个文件分别逐字节匹配运行版，文件集合及提权辅助程序一致。日志 `test-results/0.7.1-release.log`。
- 本轮生成 `release/PromptNest-Setup-0.7.1-x64.exe`、`release/PromptNest-Portable-0.7.1-x64.exe` 和 `release/SHA256SUMS-0.7.1.txt`。旧 0.7.0 包仍保留；`release/win-unpacked` 当前对应 0.7.1。
- 所有模型测试使用本机 TLS、隔离资料库、合成凭据、PNG 与 H.264 MP4。没有调用真实模型、使用用户真实密钥或修改用户原有资料库。理解图片内容不进入历史与资料库备份，公共接口不返回凭据。
- 截图位于 `test-results/creative-workflow.png`、`creative-workflow-compose-narrow.png`、`creative-workflow-settings-narrow.png`。测试产物与 release 均未纳入 Git。`git diff --check` 通过。

## 未完成事项与下一步第一条指令

1. 本轮修复、隔离验收和 Windows 本地测试包已完成。继续时先执行 `git status --short --branch`，并用 `git ls-remote origin refs/heads/main` 实时核对同步状态，再按用户新需求推进。用户已授权此项目后续直接提交并推送 GitHub；本轮收尾包含提交、推送和实时核对。不要用交接文档中的旧哈希判断远端状态。
2. 真实服务商的模型效果、费用、账户额度与公网兼容性尚未验证。需要时由用户在软件内填写其选择的接口，核对文字 / 看图、生图和短视频流程；不要把真实 key 写进代码、测试、日志或交接文件。
3. 发行物为本地未签名测试包，本轮没有上传 GitHub Release。正式签名和发行按对应目标另行准备；PLAN 的下一阶段属于规划，尚未实施。

## 关键约束与已排雷结论

- 普通文字和看图共用文本入口，视觉能力取决于所选模型；支持某种协议不代表所有模型都能看图。
- 附件最多四张，每张 8 MiB、合计 20 MiB；处理后最长边不超过 2048 像素。每次最多 32 条消息、合计 12 万字。`messageIndex` 指向原用户消息，追问不能把旧图重新挂到新消息。
- 关闭创作窗口后理解图片需重新选择。历史补过部分图片后选择「以纯文字继续」，也必须清除已补图片。
- Images 使用像素尺寸，Agnes Image 使用 1K–4K；切换、重新编辑历史、继续改图需清理不兼容参数。
- Agnes 国内 / 国际站和图片 / 视频轮换池保持隔离。只对明确 HTTP 401 或 429 有限轮换；已有任务固定原 key，超时和不明响应不重新提交。取消勾选不删除凭证，也不改其他配置。
- 空轮换池不能用 `requestedIds.length` 判断是否沿用旧池；显式空选择与省略字段语义不同。保存新 key 前仍执行配置验证，失败时保持原配置和凭证不变。
- 不向代码、测试、日志或交接写入真实 key，不访问用户真实资料库；本地未签名测试包不能描述为已正式发行。
- 仓库级 Git 代理使用现有 Windows 本机代理，未修改全局 Git 配置。Node.js 要求 >=22.13，本机 npm 工具位于 `E:/AI-code/DevEco Studio/tools/node`，运行前可加入当前终端 PATH。
