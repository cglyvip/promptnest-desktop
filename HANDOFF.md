# PromptNest 0.8.0 开发交接

## 当前总目标与验收标准

在 Windows 软件内保留 0.7.1 的提示词库、影像工作台、模型接口、多套配置、完整创作与同步能力，新增独立本机创作素材库：保存图片和视频原文件、缩略图、尺寸、视觉签名与来源，支持离线文字检索和相似画面检索，生成结果、参考帧和历史提示词版本可显式关联素材，并用不含密钥的 `.pnas` 迁移包迁移素材与模型预设公开连接信息。验收以隔离真实 Electron 流程、101 项单元回归、Windows 打包版回归及发行物逐文件一致性通过为准。

## 已完成改动清单

- 新增 `desktop/assets.mjs`：独立 `assets.sqlite` 的 `assets`、`presets` 表；SHA-256 原文件标识、原文件与缩略图 BLOB、尺寸、来源、提示词快照、标签、128 项视觉签名；`list/detail/add/update/remove/asset/exportPack/importPack/presetList`；PNAS v1 二进制头、纯元数据 JSON 清单、原文件与缩略图原始字节、摘要、PNG 块 CRC/IEND 与尾部校验；导出清理内部预设字段，公开预设按 `kind:name` 去重并幂等导入，导入后核对 4 GB 总容量。素材事务与模型预设分库协调：预设先校验写入，素材事务失败时仅回滚本次新增预设。
- 修改 `desktop/credentials.mjs`：新增只含 `kind/name/protocol/base/model` 及可选 `path/site` 的 `exportPresets()`；新增 `importPreset()`；`usePreset()` 拒绝没有本机密钥的远程预设，提示先填写本机 API 密钥，本机回环免密预设仍可用；已有同名无密钥预设的导入结果仍会提示补密钥。
- 修改 `desktop/inference.mjs`：新增 `publicConnection()` 和 `profile(..., connectionOnly)`，复用既有 HTTPS、协议类型、Agnes 站点/模型和路径校验，迁移导入的预设不会绕过连接合法性检查。
- 修改 `desktop/generation.mjs`、`desktop/main.cjs`、`desktop/preload.cjs`：暴露预设导出、素材 IPC、原文件/缩略图导出、`.pnas` 导入导出与素材库关闭；迁移导出调用 `localAssets().exportPack(localModels().exportPresets())`。
- 新增 `src/asset-signature.mjs`、`src/asset-client.mjs`：64 位亮度平均哈希加 64 个颜色采样；在渲染进程解码图片/视频，生成 384px PNG 缩略图和视觉签名；透明图缩略图使用白底。
- 新增 `src/Assets.jsx`、`src/assets.css`；修改 `src/main.jsx`：新增「创作素材」导航、搜索/类型筛选/相似画面查询、素材详情与删除、原文件/缩略图导出、迁移包导入导出、预设提示和 960×640 布局。
- 修改 `src/Generation.jsx`、`src/Studio.jsx`、`src/detail.jsx`：完成作品显式存入素材库并保留原生成编号和提示词快照；参考帧可存入素材库；提示词历史版本可显式关联到素材并保存历史正文快照及精确 `versionId`。
- 修改 `src/ModelSettings.jsx`：对无密钥导入预设显示「填写密钥」，载入公开字段但清空密钥和匿名选项，保存时更新原预设并启用；`canReuse` 在补密钥草稿中禁用，保存或切换/清除后把完整配置回传父级并刷新预设。
- 新增 `tests/assets.test.mjs`（12 项）、`tests/assets-desktop.mjs`（6 组真实 Electron PASS）；修改 `tests/creative-workflow.mjs` 增加生成结果入库、提示词版本关联素材且零模型请求回归；修改 `tests/fixture.cjs` 支持测试用 `.pnas` 打开对话框；修改 `tests/release.mjs` 核对 `desktop/assets.mjs` 在 `app.asar` 中。
- 修改 `package.json`、`package-lock.json` 版本为 0.8.0，新增 `test:assets`；修改 `README.md`、`PLAN.md` 记录 0.8.0 使用方式、边界、验收和下一阶段；本文件为最新交接。

## 已运行验证与真实结果

- 接手时工作区基于 `276b6ed`，本地 `main` 与 `git ls-remote origin refs/heads/main` 一致；未覆盖用户真实资料库，未调用真实模型。
- `npm run build`：通过，仅有原有 lucide-react `"use client"` 非阻断警告。
- `npm test`：最终 101/101 通过，0 失败、0 跳过；日志 `test-results/0.8.0-unit.log`。其中素材单测 12/12，覆盖签名、原文件/缩略图/重启、元数据、离线相似排序、PNAS 往返与损坏拒绝、5.76 MB 有效大图导出导入、包头不含二进制、缩略图 CRC 损坏拒绝、导入失败回滚、重复导入不覆盖本机预设、导出剥离内部字段、格式边界、公开预设、无密钥拒绝启用、补密钥、回环免密、非法预设拒绝及导出合并。
- `npm run test:workflow`：开发版完整创作链路 12 组 PASS，包含生成结果存入素材库、历史版本关联素材且不新增模型请求；日志 `test-results/0.8.0-workflow-dev.log`。
- `npm run test:models`：开发版 8 组 PASS，原有七种协议、Agnes 编号/素材顺序、重启续查、导出和备份隔离继续通过；日志 `test-results/0.8.0-models.log`。
- `npm run test:assets`：开发版 6 组 PASS，覆盖真实 UI 入库、原文件与缩略图导出、离线检索/相似画面、重启与 960×640 无溢出、迁移包导入幂等、公开预设无密钥且不能直接启用、通过模型设置页补密钥并启用且公共数据不含密文且主界面立即使用新配置；日志 `test-results/0.8.0-assets-dev.log`。
- `npm run test:studio`：开发版 2 组 PASS，原有工作台草稿、取帧、续拍、导出与重启回归继续通过；日志 `test-results/0.8.0-studio.log`。
- `npm run package:win`：复核修复后重新打包通过，生成 Windows x64 安装版与免安装版；未配置代码签名证书，构建跳过签名；日志 `test-results/0.8.0-package.log`。
- 设置 `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe` 后，`npm run test:assets` 6 组 PASS、`npm run test:workflow` 12 组 PASS；日志 `test-results/0.8.0-assets-package.log`、`test-results/0.8.0-workflow-package.log`。
- `npm run test:release`：通过；`app.asar` 两份运行清单及 28 个文件匹配源码和构建产物，Setup 与 Portable 各 22 个解包文件逐字节匹配运行版，文件集合及提权辅助程序一致；日志 `test-results/0.8.0-release.log`。
- 最终产物位于 `release/PromptNest-Setup-0.8.0-x64.exe`（SHA-256 `bcae2e60f63faf9fbe77622acde380f603176bf23e678e02b9cfd84eb2b37a82`）、`release/PromptNest-Portable-0.8.0-x64.exe`（SHA-256 `3c0857d2bbaf25dfa9b25a3c1a6bd318fdee432b74823dfd450c5e412959e7cb`），校验文件 `release/SHA256SUMS-0.8.0.txt`。旧版本包保留；`release/win-unpacked` 对应最终 0.8.0。产物与 `test-results/` 均未纳入 Git。`git diff --check` 通过。
- 所有素材/模型回归使用隔离资料目录、合成 PNG/MP4、临时 TLS 与命名管道、合成密钥；没有真实 API Key、Token、PEM 或用户隐私数据写入代码、测试、日志或交接。截图位于 `test-results/assets-library.png`、`test-results/creative-workflow.png` 等。

## 未完成事项与下一步第一条指令

1. 0.8.0 实现、验证和 Windows 本地测试包已完成。继续时先执行 `git status --short --branch`，并用 `git ls-remote origin refs/heads/main` 实时核对远端；用户已授权本项目后续直接提交并推送 GitHub，本轮收尾需提交、推送并实时核对新哈希，不要用交接文档中的旧哈希判断状态。
2. 真实服务商模型效果、额度、费用、公网兼容性、真实云盘/WebDAV 服务及跨电脑迁移尚未在本轮验证；需要时由用户在软件内填写自己的接口和测试素材，不要把真实密钥写入代码、测试、日志或交接。
3. 本轮已提交并推送 0.8.0 到 GitHub `main`；推送前本地提交与 `origin/main` 均从 `276b6ed` 起步。发行物是本地未签名测试包，未上传 GitHub Release，不能描述为正式签名发行。PLAN 下一阶段属于后续规划，尚未实施。

## 关键约束与已排雷结论

- 素材库独立于 `library.sqlite` 和同步协议；素材字节、迁移包不进入提示词 JSON 备份、共享目录或 WebDAV 同步。需要迁移素材时显式导出/导入 `.pnas`。
- `.pnas` 只允许公开模型连接字段；API 密钥、密文、`credentialId(s)`、`hasKey` 等不得写入。导入预设没有本机密钥时禁止启用；模型设置页必须先补密钥保存，本机回环免密预设除外。
- 导入预设复用模型接口的连接校验，拒绝非 HTTPS 远程地址、带账号/查询/片段的地址、错误协议或 Agnes 模型/站点。公开预设导入失败不能使素材库事务半完成；素材事务失败时删除本次已在模型库新增的预设。
- 素材单文件限 200 MB，迁移包限 512 MB，原文件总量限 4 GB；只接受 PNG/JPG/WebP 与 MP4/WebM，缩略图必须为有效 PNG。素材签名只用于本机相似排序，不代表语义理解。
- 生成结果、参考帧、历史版本到素材的关联均为显式操作；不自动改写当前提示词，不因关联/入库新增模型请求。结果不明时仍不得自动重发。
- 不向代码、测试、日志、提交或交接写入真实 key、Token、PEM、个人敏感信息；不访问或修改用户真实资料库。本地未签名测试包不能描述为正式发行。
- Node.js 要求 >=22.13；本机 npm 工具位于 `E:/AI-code/DevEco Studio/tools/node`，运行前可加入当前终端 PATH。仓库级 Git 代理使用现有 Windows 本机代理，未修改全局 Git 配置。
