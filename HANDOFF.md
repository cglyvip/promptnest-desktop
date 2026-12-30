# PromptNest 0.9.1 开发交接

## 当前总目标与验收标准

在 0.9.0「更细的复用控制」基础上修复快速调用的真实桌面缺口：全局快捷键此前只把窗口带到前台、不打开「快速调用」页；托盘点击提示也只在快速调用页可见。0.9.1 让快捷键切换到「快速调用」页（不关闭编辑/填写弹窗，最小化时恢复窗口），托盘菜单点击后窗口任意页面显示「已复制」提示。验收以隔离真实 Electron 流程（含操作系统级按键）、真实桌面托盘点击、112 项单元回归、Windows 打包版回归及发行物逐文件一致性通过为准。

## 已完成改动清单

- `desktop/preload.cjs`：`window.nest.quick` 新增 `onFocus(callback)`，订阅主进程 `quick:focus`（`globalShortcut` 回调已发送该消息，此前无人接收）。
- `src/main.jsx`：`App` 级 `useEffect` 订阅 `api.quick.onCopied`（任意页面显示「已复制」提示）与 `api.quick.onFocus`（`navigate('quick')` 切到快速调用页）；不关闭已打开的弹窗（编辑中的未保存内容不受影响）。
- `src/QuickCall.jsx`：移除页内 `onCopied` 订阅，改由 App 级统一订阅（避免重复 toast）。
- `tests/os-hotkey.mjs`：新增测试辅助，用 PowerShell `keybd_event` 发送操作系统级 Ctrl+Shift+F9（仅 win32）。
- `tests/reuse-desktop.mjs`：新增「注册的全局快捷键打开快速调用页」断言（返回提示词库后发 OS 按键，等待 `.quick-page`）。
- `package.json` / `package-lock.json`：版本 0.9.1。
- `README.md` / `PLAN.md`：0.9.1 修复说明与验收记录、测试表描述更新。
- 本文件为最新交接。

## 已运行验证与真实结果

- `npm run build`：通过（只剩原有 lucide-react `"use client"` 非阻断警告）。
- `npm test`：112/112 通过，0 失败 0 跳过。
- `npm run test:reuse`（开发版）：7 组 PASS（`test-results/0.9.1-reuse-dev.log`），其中新增「pressing the registered global shortcut opens the Quick Call page」：真实 OS 级 Ctrl+Shift+F9 → 主进程 globalShortcut → 页面切到 `.quick-page`。
- `npm run test:desktop`、`npm run test:layout`（开发版）：通过（1400×875 与 960×640 无横向溢出）。
- 真实桌面人工操作验证（本轮，通过系统真实窗口）：启动无夹具开发实例，保存 `CommandOrControl+Shift+F9` 后从另一窗口发送系统级按键 → 窗口被带到前台并显示「快速调用」页；先最小化窗口（`IsIconic=True`）再发键 → 恢复为可见前台且仍在快速调用页。系统托盘溢出区「PromptNest 快速调用」图标右键菜单真实点击「托盘快速调用示例」→ 剪贴板变为该条模板文本，页面出现「已复制：托盘快速调用示例」toast（MutationObserver 记录）。剪贴板前后已恢复。
- `npm run package:win`：0.9.1 打包通过，未配置签名证书跳过签名（`test-results/0.9.1-package.log`）。
- `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe`：`test:reuse` 7 组 PASS（`0.9.1-reuse-package.log`，含 OS 级快捷键断言）；`test:desktop`、`test:studio`、`test:models`、`test:assets`、`test:workflow`、`test:layout` 全部 exit=0 PASS。
- `npm run test:release`：通过（`test-results/0.9.1-release.log`）：app.asar 两份运行清单及 30 个文件匹配源码和构建产物；Portable/Setup 0.9.1 各 22 个解包文件逐字节匹配运行版；文件集合与提权辅助程序一致。
- 产物：`release/PromptNest-Setup-0.9.1-x64.exe`（SHA-256 `ba62d3af6da491ef94e4961166573f90b4644d0210200eb973af1453ce6b314f`）与 `release/PromptNest-Portable-0.9.1-x64.exe`（SHA-256 `d2dea61ac155d64d3fdf5eda7afab7791b8ab4d5e456d2da6d86949ed5393d86`），校验文件 `release/SHA256SUMS-0.9.1.txt`；旧 0.7.x / 0.8.0 / 0.9.0 包保留。测试日志与发行物未纳入 Git。
- 0.9.1 功能提交 `3cffc837c876a6c813a9fb5bf383925385f8ed6b`（「修复快速调用快捷键切页与托盘复制提示」）已推送；其后是文档交接补充提交（`efaba2f` 起）。接手时用 `git log -3 --oneline` 与 `git ls-remote origin refs/heads/main` 实时核对，不要用本文档中的旧哈希判断状态。

## 未完成事项与下一步第一条指令

1. 0.9.1 已实现、验证、打包并推送（`3cffc83`）。继续时先执行 `git status --short --branch` 与 `git ls-remote origin refs/heads/main` 实时核对远端，确认无未提交改动后，从「下一阶段」的规划方向中选一项推进。
2. 之后可继续 PLAN「下一阶段」的其余方向（跨设备真实云盘/HTTPS、模型协议扩展、素材检索增强）；均为规划，未实施。
3. 仍未验证：真实服务商模型效果、额度、费用、公网兼容性、真实云盘/WebDAV 服务及跨电脑迁移；不要把真实密钥写入代码、测试、日志或交接。

## 关键约束与已排雷结论

- `quick:focus` 由主进程 `globalShortcut` 回调发送（`win.show(); win.focus(); win.webContents.send('quick:focus')`）；渲染层现在通过 preload `onFocus` 订阅并 `navigate('quick')`。不要改成 `open(null)` 之类关闭弹窗的做法，否则会绕过编辑器未保存确认（实测前已避免）。
- `quick:copied` 现在是 App 级订阅（整个应用都能显示「已复制」toast）；不要只在 `QuickCall` 页订阅，否则托盘点击时其他页面看不到提示。
- 快捷键格式仍限制 `[A-Za-z0-9+]+`；冲突报错逻辑未动；快捷键保存 `userData/quick-call.json` 与跨重启恢复已由旧测试覆盖。
- `tests/os-hotkey.mjs` 只在 win32 发 OS 按键；其他平台 `sendQuickCallChord()` 返回 false，测试跳过该断言（不失败）。`keybd_event` 发送的是全局按键，会先激活前台窗口；测试环境用的是真实系统会话（无夹具密钥）。
- 0.9.1 的修复只动渲染层订阅与 preload，不新增 IPC 通道：主进程 `quick:focus` 发送代码自 0.9.0 起已存在。
- 发布物（release/、test-results/）不入 Git。Node.js 要求 >=22.13，本机 npm 工具位于 `E:/AI-code/DevEco Studio/tools/node`。
