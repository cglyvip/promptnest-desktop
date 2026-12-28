# PromptNest 0.6.0 交接

## 当前总目标与验收标准

用户希望补全视频生成，主要使用 [Agnes Video 2.5 Flash](https://agnes-ai.com/zh-Hans/docs/agnes-video-25-flash)。新建视频配置默认使用 `agnes-video-2.5-flash`，已有设置保持不变。支持文生视频、单独首帧、单独尾帧、双帧和图片与音频参考。确认前显示实际素材、参数和预估费用，遇到中断不自动重复提交，可预览、导出及取帧续拍。旧资料、工作台和同步保持可用。

0.6.0 开发、打包和隔离验收已完成。未实际调用外部模型、上传素材、使用真实密钥或用户资料库。真实服务的效果、费用、连接和远端中转未经验证。软件包未签名。

## 已完成改动清单

- `src/providers.mjs` 增加 agnes 协议和视频默认值。`src/agnes.mjs` 提供 flash、mediaLink、flashSpec、flashBody，统一检查时长、模式、画幅、种子、图片音频和编号引用。固定 720P、4–12 整秒、一次 1 个结果。支持 21:9、16:9、4:3、1:1、3:4、9:16。最多 5 图和 3 段音频。
- `desktop/inference.mjs` 的 profile、prepare、mediaExtension、client 处理固定官方基础地址、JSON 提交、原视频查询和下载。`desktop/generation.mjs` 的 generation、start、submit 增加中转状态、任务编号持久化、2 秒查询间隔和重启恢复。`desktop/relay.mjs` 的 localRelay 和 publishFiles 复用用户本机匹配版本的中转脚本，核对目标与版本、使用临时素材副本、清理临时目录。`desktop/main.cjs` 与 `desktop/preload.cjs` 仅增加受限的 relayInfo 调用。
- `src/ModelSettings.jsx` 的 switchProtocol 处理预设和密钥切换。`src/Agnes.jsx` 的 FlashFields、FlashBill、RelayConfirm、flashDraft 和 flashSubmission 负责素材顺序、本机图片及音频、金额估算和单次中转确认。`src/Generation.jsx` 的 Request、Result 和 Generation 处理模式隔离、编号复制、历史和重新编辑。`src/generation.css` 调整界面。
- `tests/inference.test.mjs`、`tests/generation.test.mjs`、`tests/relay.test.mjs` 覆盖协议、失败、重启、授权及临时文件。`tests/fixture.cjs`、`tests/models-desktop.mjs` 使用临时 TLS 和命名管道隔离官方请求和独立下载，验收桌面交互。`tests/upgrade.mjs` 增加 0.5.0 升级。`tests/release.mjs` 检查新模块和敏感文件隔离。
- `package.json`、`package-lock.json` 更新到 0.6.0 并包含共享模块。`README.md` 记录配置、素材、费用与恢复。`PLAN.md` 更新进度。改动留在当前工作区，未提交 Git。
- [免安装版](release/PromptNest-Portable-0.6.0-x64.exe)、[安装程序](release/PromptNest-Setup-0.6.0-x64.exe)、[安装包分块清单](release/PromptNest-Setup-0.6.0-x64.exe.blockmap)、[视频接口设置](release/PromptNest-Models-0.6.0.png)、[生成窗口](release/PromptNest-Flash-0.6.0.png)、[SHA-256](release/SHA256SUMS.txt) 位于本机 release 目录，未纳入 Git。旧版包及 0.1.0 同步服务保留。

## 已运行验证与真实结果

- `npm test` 共 62 项全部通过。含 Agnes 独立首尾帧、混合素材、错误编号、无 video_id、损坏链接、查询重启、中转停止与失败、授权目标变更、历史中链接隔离、临时文件清理。核对已安装中转脚本的摘要与适配代码一致，未执行实际上传。
- `npm run build`、`npm run package:win` 通过。lucide-react 有原有 use client 指令提示，打包未配置签名。首次 test:release 提早于免安装版写完，7-Zip 找不到目标。打包退出码 0 后重跑 `npm run test:release` 通过，app.asar 的两个运行清单和 26 个文件与源码及构建产物一致，两个包各 22 个文件逐字节一致。安装程序的 blockmap 长度匹配。两张截图均为 1400×875。`./tests/portable.ps1` 实际启动、响应、正常退出，SQLite integrity 为 ok，初始 7 条。
- 开发版和设置 `$env:PROMPTNEST_PACKAGE = 'release/win-unpacked/PromptNest.exe'` 的发行版均通过 `npm run test:models`。七种协议、双帧、音频图片参考、错误输入、切换、51% 进度、暂停重启后仅 GET、视频解码与导出原始字节、仅尾帧失败和缺少 video_id 的待核实状态均通过。使用本机 TLS 夹具和 ffmpeg 合成素材，不连接真实 Agnes。
- 发行版 `npm run test:upgrade` 通过，实际从 0.2.0、0.4.2、0.5.0 升级，资料、草稿、帧、待同步记录和原有视频配置保留。验证 0.1.0 自托管服务往返。`npm run test:desktop`、`npm run test:studio`、`npm run test:webdav -- --tls` 通过。
- 历史限制保留。此前 0.4.2 的 `npm run test:webdav -- --tcp` 曾报 `WebDAV test expected a 401 response. 连接本机回环地址超时，尚未收到 HTTP 响应。`，服务端收到 0 个请求，独立 Node 请求也报 ETIMEDOUT。当前未改网络，未重测回环 TCP。命名管道 TLS 通过不能代替公网验证。

## 未完成事项与下一步第一条指令

1. 这次指定的软件交付已完成。先看用户是否有新需求。使用时关闭旧版，在 0.6.0 中进入「AI 创作 → 视频 → 接口设置」，选 Agnes Video 2.5 Flash，仅在软件内填密钥，保存后使用。不要重复已完成的开发、打包和提交。
2. 如果要验收真实服务，须有明确的生成授权、素材范围和预算。可先用一个 4 秒纯文字镜头验证服务，再按授权范围测试本机中转、画面与音频。遇到结果未知先核实平台记录，不重复创建。
3. 若用户报告问题，先按 README 和出错模式收集脱敏字段，使用隔离测试复现后修正。不要把真实密钥、签名链接和私人素材写入代码、测试、交接或日志。

## 关键约束与已排雷结论

- 只改软件，不改电脑的网络、防火墙、证书、代理和安全设置，不用真实资料库测试。不安装或修改中转服务。用户主动允许单次中转才上传。直链由服务端访问，前端格式检查不保证实际可读。中转要求已安装匹配的 Agnes 技能脚本、本机配置、Python 和 OpenSSH。未配置时可用公开 HTTPS 直链。
- 固定向 `https://apihub.agnes-ai.com/v1/videos` POST，查询从域名根路径 `/agnesapi` 发 GET，传原 video_id 和 model_name。任务 id 可能不同，不能用它代替 video_id。以顶层 status、progress 和完成时的 url 为准。中转中断不提交生成，停止等待不等于取消计费。重新编辑后确认会新建任务。
- 生成记录仅保存文字、参数、素材类型与数量、任务编号和结果，素材栏链接和本机上传内容不写入历史。密钥由系统加密，生成库独立于提示词库。不要把敏感链接粘贴到会保存的提示词字段。每种模型仅保留一套当前配置。

