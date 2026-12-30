# PromptNest 0.9.0 开发交接

## 当前总目标与验收标准

在 0.8.0 已有的提示词库、影像工作台、模型接口、多套配置、完整创作与本机素材库之上，新增「更细的复用控制」：变量支持文字 / 数字 / 单选选项与必填，常用变量组合可命名保存并一键套用，版本历史可与当前内容逐行对照，正向提示词、负向提示词和模型参数可分段核对并分别复制，标记为快速调用的提示词可从「快速调用」页和系统托盘使用绑定快捷键调用。验收以隔离真实 Electron 流程、112 项单元回归、Windows 打包版回归及发行物逐文件一致性通过为准。

## 已完成改动清单

- 新增 `src/variable-rules.mjs`：`VARIABLE_KINDS`（text / number / choice）、`variableProblems`、`isVariableDefinition`、`definitionsValid`、`normalizeDefinitions`、`valueProblem`、`unfilledRequired`、`invalidValues`、`validCombinations`、`choiceOptions` / `rawOptions`；数字只接受有限数值，选项最多 20 个、最多 80 字、不可重复，默认值必须是已有选项，单条提示词最多 64 个变量、12 组组合。
- 修改 `src/domain.mjs`：`isContent` 接受可选的 `variableDefs` 与 `variableSets`；`promptContent` 往返这两个字段和 `quick` 标记；`savePrompt` 保留 `quick`；新增 `promptSections(prompt, type, values)` 返回 `{ positive, negative, parameters }`。
- 新增 `src/version-diff.mjs`：`lineDiff(before, after)` 用 LCS 计算逐行 added / removed / same，`versionText(content)` 对 chat 版本带角色标签；结果只用于展示，不改写文档。
- 新增 `src/quick-call.mjs`：`quickCallEntries(state)` 取未删除且 `quick === true` 的提示词（按更新时间，最多 24 条），`quickCallText` 用保存的模板与默认值渲染，不调用模型。
- 新增 `src/QuickCall.jsx` 与 `src/reuse.css`：左侧「快速调用」页、卡片复制、快捷键设置与错误提示；变量规则编辑、变量组合、差异对照、分段核对的样式。
- 修改 `src/editors.jsx`：`VariableFields` 按变量规则渲染（数字输入、选项下拉、必填标记、错误提示）；新增 `DefinitionRow` / `VariableDefinitions` 规则编辑面板；`PromptEditor.build()` 规范化并校验规则后保存。
- 修改 `src/detail.jsx`：填写变量按 `unfilledRequired` / `invalidValues` 阻止复制并切到「填写变量」；新增 `VariableSets`（保存 / 套用 / 删除组合）、`VersionDiff`（与当前对比，显示行与字段差异）、`sections` 分段核对（正向 / 负向 / 模型参数，分别复制）、更多操作「加入/移出快速调用」；`saveMeta` 只保存元数据、不打断正在填写的变量值。
- 修改 `src/main.jsx`：引入 `reuse.css` 与 `QuickCall`，侧栏新增「快速调用」入口，新 route `quick`。
- 修改 `desktop/main.cjs`：`Tray`、`globalShortcut`、`nativeImage`；新增 `refreshQuickTray` / `installQuickTray` / `notifyQuick`；IPC `quick:list`、`quick:copy`（写剪贴板并记录一次使用）、`quick:settings`（保存 / 清除快捷键，冲突时报错）；快捷键保存到 `userData/quick-call.json`，启动时 `loadQuickSettings` 重新注册；`publish()` 后刷新快速调用，启动安装托盘，`will-quit` 注销快捷键并销毁托盘。测试夹具环境不安装托盘。
- 修改 `desktop/preload.cjs`：暴露 `window.nest.quick.{list,copy,settings,onCopied}`。
- 修改 `package.json` / `package-lock.json`：版本 0.9.0；新增 `test:reuse`；构建 `files` 加入 `src/variable-rules.mjs`、`src/quick-call.mjs`。
- 新增 `tests/variable-rules.test.mjs`（6 项）、`tests/version-diff.test.mjs`（3 项）、`tests/quick-call.test.mjs`（2 项）、`tests/reuse-desktop.mjs`（6 组真实 Electron PASS）；修改 `tests/release.mjs` 在 asar 文件校验中要求 `src/variable-rules.mjs`、`src/quick-call.mjs`。
- 修改 `README.md`、`PLAN.md`：0.9.0 使用说明、验收与下一阶段；本文件为最新交接。

## 已运行验证与真实结果

- 接手时 `git status --short --branch` 干净，`git ls-remote origin refs/heads/main` 与本地均为 `9ef9cd622a6a0935ce363a9c8b4b83e6ff07684e`（0.8.0 发布提交）。本轮推送 `b2f9d2d9e8633d84a5fc21d2d77af944f6c0e5e5`（0.9.0 发布）与 `ee2dba8b5c635cbe8bb1220c12e67ab80c099a02`（快捷键持久化与复测）后，本地 `HEAD` 与 `origin/main` 均为 `ee2dba8b5c635cbe8bb1220c12e67ab80c099a02`。
- `npm run build`：通过，仅有原有 lucide-react `"use client"` 非阻断警告。
- `npm test`：112/112 通过，0 失败、0 跳过；日志 `test-results/0.9.0-unit.log`。新增 11 项单测覆盖规则校验、数字 / 选项 / 必填、规范化、组合边界、promptSections、逐行 diff 与快速调用入口。
- `npm run test:reuse`（开发版）：6 组 PASS；日志 `test-results/0.9.0-reuse-dev.log`。覆盖规则保存、必填拦截、数字非法拦截、选项下拉、复制文本；组合保存 / 套用；版本差异；分段复制；快速调用页面复制与快捷键设置（`CommandOrControl+Shift+F9` 在本机可注册；`CommandOrControl+Alt+P` 被占用并正确报错）；重启持久化与 960×640 无横向溢出。
- `npm run test:desktop`、`npm run test:layout`：通过（1400×875 与 960×640 无横向溢出）；日志 `test-results/0.9.0-desktop-dev.log`。
- `npm run test:studio`、`npm run test:assets`、`npm run test:workflow`（开发版）：既有 2 / 6 / 12 组全部 PASS（素材与工作台回归）。
- `npm run package:win`：重新打包 0.9.0 通过；未配置签名证书，跳过签名；日志 `test-results/0.9.0-package.log`。
- 设置 `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe` 后：`test:reuse` 6 组 PASS（`test-results/0.9.0-reuse-package.log`）、`test:desktop` 通过（`0.9.0-desktop-package.log`）、`test:studio`、`test:models`（8 组）、`test:assets`（6 组）、`test:workflow`（12 组）全部 PASS（`0.9.0-*-package.log`）。
- `npm run test:release`：通过；`app.asar` 两份运行清单及 30 个文件匹配源码和构建产物，Setup 与 Portable 各 22 个解包文件逐字节匹配运行版，文件集合及提权辅助程序一致；日志 `test-results/0.9.0-release.log`。
- 产物：`release/PromptNest-Setup-0.9.0-x64.exe`（SHA-256 `f850cfc993b8d7fae2a449169023964c88c8afc0a6490fcc34ceb3e53eaea8e5`）与 `release/PromptNest-Portable-0.9.0-x64.exe`（SHA-256 `c1b00812069366db4648b70cac3ddebea964bee4e049de47cb1d19841bb6136b`），校验文件 `release/SHA256SUMS-0.9.0.txt`；旧 0.7.x / 0.8.0 包保留。测试日志与发行物未纳入 Git。
- 未真实点击系统托盘菜单，也未在真实桌面会话中按全局快捷键（测试进程通过接口验证注册与持久化）；真实服务商模型、真实云盘 / WebDAV、跨电脑迁移仍未验证。没有使用真实 API Key 或用户真实资料库。

## 未完成事项与下一步第一条指令

1. 0.9.0 实现、验证与 Windows 本地测试包已完成。继续时先执行 `git status --short --branch`，并用 `git ls-remote origin refs/heads/main` 实时核对远端；用户已授权本项目后续直接提交并推送 GitHub，本轮收尾需提交、推送并实时核对新哈希，不要用交接文档中的旧哈希判断状态。
2. 真实服务商模型效果、额度、费用、公网兼容性、真实云盘/WebDAV 服务及跨电脑迁移尚未在本轮验证；需要时由用户在软件内填写自己的接口和测试素材，不要把真实密钥写入代码、测试、日志或交接。
3. 系统托盘菜单点击与全局快捷键的实际桌面体验（前台唤起、到点复制）尚未人工验证；快捷键冲突已在隔离进程中验证。PLAN 的后续阶段属于规划，尚未实施。

## 关键约束与已排雷结论

- 变量规则是可选的扩展字段：没有规则的提示词保持旧行为；`isDocument` 必须继续接受不带 `variableDefs` / `variableSets` / `quick` 的旧文档。`promptContent` 只在 `variableSets` 非空时写入该字段，`JSON.stringify` 比较不会误判改动。
- 必填或类型不符时复制会被拦截并提示，未设规则的变量仍允许「保留占位符复制」；数字只校验格式，不改写用户输入（`3.0` 等也合法）；选项变量只能选已有选项；`normalizeDefinitions` 只保留仍被正文 / 字段 / 镜头设定引用的变量规则。
- 变量组合最多 12 组、名称 48 字、值 8000 字；同名组合覆盖旧值，超过 12 组时移除最旧一组。保存组合走 `saveMeta`，不重置正在填写的输入。
- 版本差异是只读展示，不修改文档；`lineDiff` 用 30000 字符内的行级 LCS（`Uint16Array`），不处理词级差异。
- 快速调用只读缓存的模板与默认值并写入剪贴板，不发起模型请求；`quick:copy` 会记录一次使用（更新 usage 并触发同步）。托盘菜单在打包版 / 普通开发启动安装，`PROMPTNEST_TEST_PIPE` 测试夹具环境跳过安装；`globalShortcut.unregisterAll()` 在退出时清理。快捷键格式限制为 `[A-Za-z0-9+]+`，冲突或占用会返回错误。快捷键写入 `userData/quick-call.json` 并跨重启恢复（测试已断言）；文件只有快捷键字符串，没有凭据或提示词。
- 0.9.0 新增 `src/variable-rules.mjs` 与 `src/quick-call.mjs` 被主进程动态导入，必须留在 `package.json build.files`；`tests/release.mjs` 已将其列为 asar 必需文件。`src/QuickCall.jsx` 与 `reuse.css` 只经 Vite 打包进 `dist/`。
- 不向代码、测试、日志、提交或交接写入真实 key、Token、PEM、个人敏感信息；不访问或修改用户真实资料库。本地未签名测试包不能描述为正式发行。Node.js 要求 >=22.13，本机 npm 工具位于 `E:/AI-code/DevEco Studio/tools/node`。
