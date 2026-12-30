# PromptNest 0.11.0 开发交接

## 当前总目标与验收标准

在 0.10.0 之上为「AI 创作 → 文本」增加可选的 SSE 流式文字响应：勾选「逐段显示回复」后，Chat Completions、Responses、Anthropic Messages、Google Gemini 四种文本协议边生成边显示；完成前锁定动作，停止、断线或重启后保留已收文字且不重发。验收以 146 项单元回归、开发版与打包版的隔离真实 Electron 流式端到端 7 条 PASS、其余打包版回归及 0.11.0 发行物逐文件一致性通过为准。

## 已完成改动清单

- `desktop/text-stream.mjs`（新增）：`createSSEParser` 增量 SSE 解析（多行 data、注释、CRLF 跨块、无结尾空行）；`streamText(protocol, response, onDelta, { limitBytes, complete })` 按协议解析 `StreamTextError(message, terminal)`。Chat 读 `choices[0].delta.content` 须 `finish_reason: stop`；Responses 读 `response.output_text.delta` 且须 `response.completed`，用原 `textResult` 校验最终对象；Anthropic 读 `text_delta`、忽略思考块、多文字块换行衔接、须 `end_turn`/`stop_sequence`；Gemini 忽略思考片段、须 `finishReason: STOP`。工具调用、拒绝、截断、空回复、无法识别数据显式报错；单响应 4 MB 上限。
- `desktop/inference.mjs`：`prepare` 仅在 `input.stream === true` 时写入 `textOptions.stream`；`build` 对 chat/responses/anthropic 请求体加 `stream: true`（Gemini 不加）；`client` 新增 `stream(spec, frames, onDelta)`，要求 kind text 且 spec.stream，校验 `text/event-stream` 响应头（否则提示且不重试），凭据跨增量拆分时停止保存（最小后缀缓冲），结束时再查反射密钥，返回完整文本。新建 `ModelError` 透传 `terminal`。
- `src/providers.mjs`：`endpoint(config, first, stream)` 对 Gemini 流式改用 `/models/{model}:streamGenerateContent?alt=sse`。
- `desktop/generation.mjs`：流式任务摘要带 `stream: true`；独立 `stream()` 路径接 `client.stream`，增量写 `drafts`，每 500ms 节流落盘 `result`，`detail().text` 实时返回；只有完整通过校验才 `state: done`；停止/断线/关闭为 `unknown` 并拼「已收下的部分文字保存在本机」；`close()` 先持久化草案且幂等；`remove` 清草案。
- `src/Generation.jsx`：文字「文字生成参数（可选）」新增「逐段显示回复」复选框（默认关闭）；提交带 `stream`；结果页新增 `.ai-stream-note`（「正在逐段接收回复… 已收下 N 字」）与 `.ai-answer.streaming`，流式中隐藏等待块、锁定复制/存入提示词库/继续对话/新对话/转生图词/转视频词；请求地址与回执地址显示流式端点；`params` 显示「逐段显示」；重新编辑与继续对话沿用 `request.stream`。
- `src/generation.css`：`.ai-answer.streaming`、`.ai-stream-note` 样式。
- `tests/text-stream.test.mjs`（新增，12 项）：SSE 解析；四协议增量与合并；错误分支；字节上限；Gemini 流式端点。
- `tests/inference.test.mjs`（+11 项）：四协议流式请求体/端点/拼接；非流式不带 stream；非事件流拒收且不重试；凭据跨增量拦截；无 stream 标志拒绝。夹具鉴权改为按协议识别 x-api-key / x-goog-api-key / Bearer。
- `tests/generation.test.mjs`（+4 项）：只在完整时 done 并保存全文；提前结束为 unknown 且保留部分并单次请求；停止保留部分且 unknown；关闭应用持久化草案且重启不续传；新增 `controlledStream` 可中止流夹具、`events` 返回值。
- `tests/text-stream-desktop.mjs`（新增）：真实 TLS 命名管道、门控 SSE 的 Electron E2E（7 条 PASS）。
- `package.json` / `package-lock.json`：0.11.0，新增脚本 `test:stream`；`build.files` 的 `desktop/**/*` 已覆盖新模块。
- `README.md` / `PLAN.md`：0.11.0 流式说明、协议表补充、`test:stream` 行、验收章节。

## 已运行验证与真实结果

- `npm run build`：通过（仅原有 lucide-react `"use client"` 非阻断警告）。
- `npm test`：146/146 通过，0 失败 0 跳过（`test-results/0.11.0-unit.log`）。
- `node tests/text-stream-desktop.mjs`（开发版）：7 条 PASS（`test-results/0.11.0-stream-dev.log`）：选项保存；门控 chat 流逐段显示、完成前按钮锁定、完成后全文一致且 `request.stream=true`；停止保留部分并 unknown；断线+重启保留部分且全程仅 1 次 POST；Responses/Anthropic/Gemini 同 UI 流式完成；未勾选时不发送 stream。
- `npm run package:win`（需把 `E:/AI-code/DevEco Studio/tools/node` 加入 PATH）：0.11.0 打包通过，未配置签名证书跳过签名（`test-results/0.11.0-package.log`）。最终包：Setup 113399621 字节 SHA-256 `de10c9f871f9e5650af02d0b76e9f905bb2081116e5259abe25de4017833e8e9`；Portable 103170761 字节 SHA-256 `a2faba866efa4116664cb613d3da1a6e54a03e3a435ed43d8fdef145770fe909`；校验文件 `release/SHA256SUMS-0.11.0.txt`；旧 0.7.x/0.8.0/0.9.0/0.9.1/0.10.0 包保留。
- `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe`：`test:stream` 7 条 PASS（`0.11.0-stream-package.log`）；`test:models` 8、`test:reuse` 7、`test:studio` 1、`test:workflow` 12、`test:layout`、`test:assets` 9、`test:desktop` 2 全部 exit=0 PASS（`0.11.0-*-package.log`）。
- `node tests/release.mjs`：通过（`0.11.0-release.log`）：app.asar 2 份运行清单与 32 个文件匹配源码与构建产物（含 `desktop/text-stream.mjs`）；Portable 0.11.0 与 Setup 0.11.0 各 22 个解包文件逐字节匹配运行版；含提权辅助程序一致。
- 测试日志、截图、`release/` 未纳入 Git。功能提交与推送哈希见 `git log -2 --oneline` 与 `git ls-remote origin refs/heads/main`（HANDOFF 在提交内，无法写入本次哈希）。

## 未完成事项与下一步第一条指令

1. 先执行 `git status --short --branch` 与 `git ls-remote origin refs/heads/main` 实时核对，确认远端与本地一致后，从 PLAN「下一阶段」的其余方向选一项推进：结构化输出、真实云盘/HTTPS 部署、素材更多检索维度。
2. 仍未验证：真实服务商四种协议的流式兼容性、额度、费用、公网代理行为、真实云盘/WebDAV 服务及跨电脑迁移；不要把真实密钥写入代码、测试、日志或交接。
3. 流式的人工观感（真实长回复的滚动、触控板、缩放）未做人工操作，仅自动化真实 Electron 窗口与临时 TLS 管线验证。

## 关键约束与已排雷结论

- `stream` 仅在 `input.stream === true` 时进入 spec；非流式请求的 body 不能出现 `stream` 字段（有单测断言）；旧 0.10.0 记录无 `stream` 字段，读取时按非流式处理。
- Gemini 流式端点是 `/models/{model}:streamGenerateContent?alt=sse`，请求体不加 `stream`；其它三协议在原路径加 `stream: true`。
- 代理回显凭据时即使被拆到多个增量也要拦截：`inference.mjs` 用「当前累积后缀是否为 key 前缀」的最小回退缓冲，出错时把未含 key 的残留增量交给 `onDelta` 后再抛错。不要改回按 key 长度固定回退（曾导致首字延迟 400ms 且尾字丢失）。
- 流式失败语义：终止性错误（拒绝/工具调用/incomplete）→ `failed`；停止/断线/关闭 → `unknown`（可能已计费）；两者都保留 `text` 部分并提示「已收下的部分文字保存在本机」。`resume` 仍只适用于带 `remote` 的 `paused` 任务，流式任务没有续传。
- `generation.detail(id)` 在流式中返回草案文本；`history(0)` 的 summary 不含 text（与原行为一致）。`close()` 幂等并会先持久化草案。`controlledStream` 测试需要 `signal` 绑定才能模拟中止。
- UI：流式中的 `.ai-answer` 使用 `streaming` 类并自动滚到底部；`ai-stream-note` 仅在 `running && job.stream` 时出现。流式过程中禁用复制/入库等动作的断言依赖 `streaming` 布尔来自 summary 的 `stream` 字段（已加到 job summary）。
- 测试夹具：`text-stream-desktop.mjs` 必须带 `PROMPTNEST_TEST_FLASH=1`（走真实 TLS `undici` 管线），否则 `fixture.cjs` 的另一分支会把响应整体缓冲，门控分块永远不到。Gemini 流式请求的 model 在 URL 不在 body，断言按 URL 检查。
- 打包排雷：`package:win` 需先把 DevEco node 加入 PATH；本次共打了多遍包（渲染文案、`?? {}` 桌面修正各一次）；最终验证以最后一版包为准，哈希见上。
- 单元测试数量基线：0.11.0 为 146（原 119 + 新 27）。`tests/generation.test.mjs` 新用例直接 `generation(file, vault, ...)` 重开，需 `close()` 后才能删临时目录（EBUSY 已修）。
- 模型配置/密钥/生成记录仍只在 `generation.sqlite`，不进入提示词同步、JSON 备份或 `.pnas` 迁移包。流式与原请求共享同一加密与摘要逻辑。
