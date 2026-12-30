# PromptNest 0.12.0 开发交接

## 当前总目标与验收标准

在 0.11.0 之上为「AI 创作 → 文本」增加可选的「按 JSON 结构回复」：勾选并填写 JSON Schema 后，Chat Completions、Responses、Anthropic Messages、Google Gemini 四种文本协议按各自的严格结构化字段发送；本地先校验 Schema，回复本地解析并通过同一 Schema 才记为完成，不符合的为「未成功」且不重试。验收以 164 项单元回归、开发版与打包版的隔离真实 Electron 结构化端到端 8 条 PASS、流式 7 条回归、其余打包版回归及 0.12.0 发行物逐文件一致性通过为准。

## 已完成改动清单

- `src/json-schema.mjs`（新增，共享，无 Node API）：`checkSchema` / `parseSchemaText` 校验并规范化 Schema（只接受四家严格模式共同子集：object 根；每个 object 有 properties、全部字段必填、`additionalProperties: false`；可选值用可空类型数组；enum 仅字符串；拒收 minimum/maxLength/pattern/$ref 等）；上限 20 KB、6 层、100 字段、100 个 enum。`validateValue(schema, value)` 返回带 `$.path` 的错误数组；`EXAMPLE_SCHEMA` 供界面「填入示例 Schema」。
- `desktop/inference.mjs`：`prepare` 在 `input.schema != null` 时 `checkSchema` 规范化写入 `textOptions.schema`（ModelError 呈现）；`textBody` 映射：Chat `response_format.json_schema`（name `response`, strict true）、Responses `text.format`（json_schema/strict）、Anthropic `output_config.format`（type json_schema/schema）、Gemini `generationConfig.responseMimeType: 'application/json'` + `responseJsonSchema`；新增导出 `checkStructured(text, schema)`：JSON.parse 失败或 validateValue 有错都抛 `ModelError(..., true)`，消息只含字段路径不含回复原文；`run` 与 `stream` 在凭据反射检查后调用 `checkStructured`。
- `desktop/generation.mjs`：任务摘要对 `spec.schema` 写 `structured: true`；其余记录沿用既有的 `request` JSON 保存 schema（`detail().request.schema`）。
- `src/Generation.jsx`：`init` 新增 `structured: false, schemaText: ''`；文字参数区新增复选框「按 JSON 结构回复」、条件显示的 JSON Schema textarea（`aria-label="JSON Schema"`）、「填入示例 Schema」按钮和严格子集提示；提交时 `structured === true` 才 `parseSchemaText(form.schemaText)` 进 payload；`params` 加「结构化 JSON」；结果页 `shown` 为缩进 JSON（流式中部分文本 parse 失败则原样），完成时显示 `已按 JSON Schema 在本地校验通过。`（`.ai-schema-note`）；回执新增 `<details class="ai-schema-receipt">` 显示 Schema；`usePrompt`、`converse` 回填 `structured`/`schemaText`。
- `src/generation.css`：`.ai-schema`、`.ai-schema-note`、`.ai-schema-receipt pre` 样式。
- `tests/json-schema.test.mjs`（新增 4 项）：规范化、子集拒收、上限、`validateValue` 路径。
- `tests/inference.test.mjs`（+11 项，共 37）：四协议结构化请求体与非结构化缺省（各 2 条）、非 JSON/缺字段/多字段/类型不符/enum 终止失败且不泄露 key 且不重试、prepare 拒收、流式完成后校验并失败不重试。
- `tests/generation.test.mjs`（+3 项，共 19）：结构化任务记录 schema 并成功保存/重启保留；不合规回复 `failed` 无文本单次请求；流式结构化成功与失败保留部分文字。
- `tests/structured-desktop.mjs`（新增）：真实 TLS 命名管道 + Electron 窗口 E2E，8 条 PASS。
- `tests/release.mjs`：归档文件清单加入 `src/json-schema.mjs`。
- `package.json` / `package-lock.json`：0.12.0；新增 `test:structured` 脚本；`build.files` 加入 `src/json-schema.mjs`。`README.md` / `PLAN.md`：0.12.0 结构化说明、协议表、`test:structured` 行、验收章节。

## 已运行验证与真实结果

- `npm run build`：通过（仅原有 lucide-react `"use client"` 非阻断警告）。
- `npm test`：164/164 通过，0 失败 0 跳过（`test-results/0.12.0-unit.log`）。
- 开发版 `node tests/structured-desktop.mjs`：8 条 PASS（`0.12.0-structured-dev.log`）：选项可用；非法/非严格 Schema 本地拒收且零请求（含 broken JSON、minimum、additionalProperties:true）；合法 chat Schema 发送并本地校验、缩进显示、回执与 `detail.structured=true`；非 JSON 与不合规回复 `failed` 不重试；重启后记录保留不重发（单次请求计数不变）；Responses/Anthropic/Gemini 各自字段同一 UI；未勾选时不发结构化字段。
- 开发版 `node tests/text-stream-desktop.mjs`：7 条 PASS（`0.12.0-stream-dev.log`，流式回归通过）。
- 打包 `npm run package:win`：0.12.0 成功，未配签名跳过（`0.12.0-package.log`）。Setup 113403929 字节 SHA-256 `7ff22b830e66f960b8a55159482390bdc357a9c5049e1af7d049d0b9daef6f72`；Portable 103174702 字节 SHA-256 `8830a04e696e29d4e46984c96be7bda9e7d4f1708ea03fcab79f9f11e7f86512`；校验文件 `release/SHA256SUMS-0.12.0.txt`；旧 0.7.x–0.11.0 包保留。
- `node tests/release.mjs`：通过（`0.12.0-release.log`）：app.asar 2 份清单 + 33 个文件匹配源码与构建产物（含 `src/json-schema.mjs`）；Portable 0.12.0 与 Setup 0.12.0 各 22 个解包文件逐字节匹配运行版；提权辅助程序一致。
- 打包版（`PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe`）：`test:structured` 8 条 PASS（`0.12.0-structured-package.log`）；`test:stream` 7 条 PASS（`0.12.0-stream-package.log`）；models-desktop、creative-workflow、assets-desktop、reuse-desktop、studio、layout、desktop 全部 exit=0 PASS（`0.12.0-*-package.log`）。

## 未完成事项与下一步第一条指令

1. 先执行 `git status --short --branch` 与 `git ls-remote origin refs/heads/main` 实时核对，确认远端与本地一致后，从 PLAN「下一阶段」的其余方向选一项推进：真实云盘/HTTPS 部署、素材更多检索维度。
2. 仍未验证：真实服务商四种协议的结构化输出兼容性（严格模式字段、支持的 Schema 关键字与模型能力）、额度、费用、公网代理行为、真实云盘/WebDAV 服务及跨电脑迁移；不要把真实密钥写入代码、测试、日志或交接。
3. 结构化结果的界面缩进显示与回执只有自动化真实 Electron 窗口验证，未做人工观感检查。

## 关键约束与已排雷结论

- Schema 只接受四家严格模式共同子集；`required` 可省略（视为全部字段必填），`properties` 必须非空，`additionalProperties` 必须为 `false`，否则本地报错不发送。不要放宽 `minimum`/`maxLength`/`pattern`/`$ref`—— Anthropic 结构化输出不支持这些约束。
- 四种协议字段不同：Chat `response_format.json_schema`、Responses `text.format`（两者都带 `name: 'response'` 与 `strict: true`）、Anthropic `output_config.format`（仅 `type`/`schema`，无 name/strict）、Gemini `generationConfig.responseJsonSchema` + `responseMimeType`。向 Gemini 请求体不能加 `stream`。
- 未勾选/未传 schema 时，请求体不得出现 `response_format`、`text`、`output_config`、`generationConfig`（有测试断言），旧记录无 schema 字段按非结构化处理。
- 结构化校验在 `textResult` 之后、凭据反射检查之后执行；失败 `ModelError(terminal=true)` 在非流式 `generation.start` 里因 `job.remote` 为空判 `failed`；流式 `generation.stream` 里 `err.terminal === true` 也判 `failed` 并保留已收文字（部分文字可能是半截 JSON，属有意保留）。
- `checkStructured` 的错误消息只列前 3 处字段路径（`$.title` 等），不要把模型回复原文写进错误或日志。回复若含密钥会被现有反射检查先拦下（非 terminal 的 unknown），不要把它当作结构化校验失败。
- `prepare` 的 schema 校验只对 `kind === 'text'` 生效；图片/视频传 schema 会被忽略（界面也不显示该选项）。界面只在 `form.structured === true` 时才解析 `schemaText`，空文本框点确认会报「JSON Schema 不是有效的 JSON」。
- 流式 + 结构化同时勾选：`api.stream` 逐段 onDelta 原文，完成后 `checkStructured`；不合法 → `failed` 并保留已收文字（不是 unknown）。`stream` 与 `schema` 在 `request` 中独立保存、互不派生。
- 0.12.0 功能与本文档提交 `21871be`（已推送至 origin/main，`21871bea7cfcc3bffa5f5f2c8e973ccd68281972`）。
- 打包排雷：`package:win` 需先把 `E:\AI-code\DevEco Studio\tools\node` 加入 PATH；本次 `npm.cmd` 不在默认 PATH（node 在 codex runtime 里）。PowerShell 写入中文文档要用 `[IO.File]::WriteAllText(..., UTF8Encoding($false))` 保持 LF，否则 git diff 全文件。
- 单元测试数量基线：0.12.0 为 164（0.11.0 的 146 + 4 json-schema + 11 inference + 3 generation）。`tests/generation.test.mjs` 的 mock fetch 返回普通对象会使 `response.ok` undefined（HTTP undefined），必须 push `Response.json(...)`。
- 模型配置/密钥/生成记录（含 schema 与 structured 标记）仍只在 `generation.sqlite`，不进入提示词同步、JSON 备份或 `.pnas` 迁移包；schema 是用户输入的公开结构，无凭据。