# PromptNest 0.5.0 交接

## 当前总目标与验收标准

用户在 0.4.2 的 WebDAV 修复后又要求把文本、生图和视频模型 API 接入桌面版，明确选择「通用接口，文本、图片和视频可分别配置」。从提示词库或工作台发起，在确认前核对服务、模型、内容、附件与费用。文本结果能继续生成图片或视频，图片可作首尾帧，视频可预览、导出、取帧续拍。中断后不自动重新提交，原有资料库、草稿、同步和历史不受影响。

0.5.0 已完成软件开发、Windows x64 打包与隔离验收。未使用真实账号、用户资料库或收费模型，未修改电脑配置。第三方模型服务和真实跨电脑网盘仍未实测。

## 已完成改动清单

- `src/providers.mjs` 定义六种协议和路径。`desktop/inference.mjs` 的 profile、prepare、client、publicAsset 处理配置、请求、模型列表、原任务查询、结果解析与下载。文本支持 Chat Completions 和 Responses，图片支持 Images 生成和编辑，视频支持 Videos、火山方舟和自定义相对路径的通用 JSON。
- `desktop/generation.mjs` 的 generation 在独立的 generation.sqlite 中保存配置、请求文字、结果及任务编号。系统加密保存密钥。只允许一个生成任务同时运行。先保存视频编号再查询。停止或重启后有编号可续查，无编号且结果不明时标记待核实。`desktop/main.cjs` 的 localModels 延迟打开此库，`desktop/preload.cjs` 提供受限的调用接口。保持 library.sqlite 和现有同步格式不变。
- `src/ModelSettings.jsx`、`src/Generation.jsx` 和 `src/generation.css` 实现三类设置、按类型保留当前窗口内的编辑、发送预览、计费说明、历史、重启续查、结果导出与回填。`src/main.jsx`、`src/detail.jsx`、`src/Studio.jsx`、`src/frames.jsx` 接通模板、影像工作台、参考帧和取帧续拍。`src/shot.mjs` 的 frameRatio 按实际像素选择最接近的画幅。`src/ui.jsx` 的 Modal 限制 Esc 只作用于顶层。
- `tests/inference.test.mjs`、`tests/generation.test.mjs` 和 `tests/shot.test.mjs` 补充协议、任务状态、存盘、重启和画幅回归。`tests/models-desktop.mjs` 验证完整桌面交互，`tests/tls-fixture.mjs` 与 `tests/webdav-desktops.mjs` 共用测试运行目录和临时证书。`tests/upgrade.mjs` 增加 0.4.2 升级，`tests/release.mjs` 检查新增模块与测试文件隔离。
- `package.json`、`package-lock.json` 版本为 0.5.0，新增 `npm run test:models` 并打包协议模块。`README.md` 含配置方法、可选协议、数据范围和测试说明，`PLAN.md` 已更新。
- 交付 [免安装版](release/PromptNest-Portable-0.5.0-x64.exe)、[安装程序](release/PromptNest-Setup-0.5.0-x64.exe)、[安装包分块清单](release/PromptNest-Setup-0.5.0-x64.exe.blockmap)、[接口设置](release/PromptNest-Models-0.5.0.png)、[提交预览](release/PromptNest-Create-0.5.0.png)、[生成记录](release/PromptNest-History-0.5.0.png) 和 [SHA-256 清单](release/SHA256SUMS.txt)。保留全部旧版安装包、免安装包和 0.1.0 同步服务。当前 Windows 构建未签名。

## 已运行验证与真实结果

- `npm test` 共 53 项全部通过，含 11 项协议、6 项任务存储与恢复、15 项 WebDAV。修复前复现过服务商返回失败状态并附带错误对象时误判为已暂停。修复后即时失败和查询失败均保留任务编号并正确结束。另验证了不完整文本、地址变更、错误编号、0 秒、下载重定向和中断后不重发。
- `npm run build`、`npm run package:win`、`npm run test:release` 和 `./tests/portable.ps1` 通过。构建有 lucide-react 的 use client 提示和未签名提示。app.asar 内 2 个运行清单、24 个文件通过核对。两个包各 22 个运行文件逐字节一致，提权辅助文件一致。免安装版在临时目录启动、响应和关闭正常，SQLite integrity 为 ok，初始 7 条。15 个安装包及服务包校验值、分块总长度、3 张 1400×875 截图解码和 README 本地链接通过。
- 开发版和设置 `$env:PROMPTNEST_PACKAGE = 'release/win-unpacked/PromptNest.exe'` 的发行版均通过 `npm run test:models`。真实 Electron 经 Windows 命名管道和临时 TLS 证书连接隔离服务，使用 ffmpeg 测试素材。每轮 7 次生成提交，覆盖六种协议、单图生成与编辑、模板变量和角色、双帧顺序、两个尺寸、嵌套弹框、已有尾帧确认、暂停重启只查原任务、失败与删除、取帧续拍和备份隔离。PNG、MP4 原文件字节一致。未连接外部模型。
- 接手复核再次运行 `npm test`，53 项全部通过。再次运行 `npm run build`，生产构建成功，仅有 `lucide-react` 的 `use client` 模块级指令提示，未产生构建错误。未重新打包，因为交付包已在本交接前完成且本轮没有代码改动。
- 两版均通过 `npm run test:desktop`、`npm run test:studio`、`npm run test:webdav`、`npm run test:webdav -- --tls`。开发版 `npm run test:service`、发行版 `test:pair`、`test:upgrade`、`test:layout`、`test:scale` 通过。验证了 MP4 和 WebM 取帧、从 0.2.0 和 0.4.2 真实免安装包升级、0.1.0 自托管服务、双端同步与冲突、回收站、一万条记录检索。0.4.2 原有待同步修改、未入库草稿、首帧及资料库在配置模型和重启后保留。
- 之前 0.4.2 的 `npm run test:webdav -- --tcp` 在本机失败，报错为 `WebDAV test expected a 401 response. 连接本机回环地址超时，尚未收到 HTTP 响应。` 服务端收到 0 个请求，独立 Node 请求也报 `ETIMEDOUT`。此次没有环境变化，未重复该测试。命名管道 TLS 验证了响应截断、离线保存与重启补传，不能据此认定 TCP 或公网已通过。

## 未完成事项与下一步第一条指令

1. 本次软件交付已完成。使用时建议先从旧版导出完整 JSON 备份，关闭旧版后打开 0.5.0 免安装版。在「AI 创作 → 接口设置」按类型选择协议，填服务商的基础地址、模型 ID 和密钥。仅保存不联网。没有新问题或环境变化时无需重做已通过的验证和打包。
2. 若用户指定新的服务商或反馈不兼容，先按 `README.md` 的「可选协议」和 `desktop/inference.mjs` 对照服务商要求，使用脱敏样例补充测试。真实服务测试需明确授权服务、可发送素材和收费预算。不要在对话、代码、命令或日志中索取、记录真实密钥。
3. 若用户说明网络环境已变化并要求继续验收，在允许回环 TCP 的 Windows 环境按上一节设置发行程序路径，运行 `npm run test:webdav -- --tcp`。真实网盘验收另需授权的私人测试目录和隔离资料库。先只读验证，再双端新增、精修、冲突、回收站与本机数据隔离。

## 关键约束与已排雷结论

- 用户要求只改软件，电脑以后维护。不要改网络、防火墙、证书、代理或安全软件，不用用户真实库做测试。测试临时证书仅在隔离进程内受信任。
- 每类模型只保留一套当前配置。通用 JSON 须与既定字段匹配。只支持首帧的协议不能静默丢弃已选尾帧。发送选择与工作台现有图片分开判断。仅选择「继续查询」会沿用原任务，重新编辑后确认生成属于新提交，可能再次计费。
- 密钥、生成记录及生成媒体独立保存在本机。主动存入资料库的文本按同步规则处理。工作台草稿、参考帧、用量不随库同步。WebDAV 使用 HTTP Basic，远端须 HTTPS，父目录验证通过后才合并。网盘内的变更和历史是明文 JSON，只使用私有目录。

