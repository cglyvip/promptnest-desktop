# PromptNest 0.14.0 开发交接

## 当前总目标与验收标准

在 0.13.0 的基础上为「创作素材」增加全库标签管理：重命名、合并到已有标签、移除标签；先预览影响、确认时核对成员、整批事务写入，保留素材原文件和其他字段。离线本机 SQLite 完成，不进入提示词同步。已通过 172 项单测、开发版和打包版素材各 13 条 PASS、0.14.0 归档与双包校验、打包版关联回归；已推送 GitHub `main`。

## 已完成改动清单

- `desktop/assets.mjs`：共享 `writeTags(prepare)` 事务；`applyTags` 在 `BEGIN IMMEDIATE` 内重新核对选中素材，保留原有接口和规则。新增 `planTagChange(change)`、`previewTagChange(change)`、`applyTagChange(change, revision)`；从所有含源或目标标签的记录计算影响及成员摘要，原标签不存在、重命名目标已存在、合并目标不存在、成员摘要变化均拒绝，写入异常整批回滚。重命名原地改名，合并保留目标位置并去重；移除只去标签。`tagCounts()` 每项素材对同名标签最多计一次。
- `src/asset-tags.mjs`：新增 `newAssetTagName(value)`，验证单个新名称（非空、48 字符以内、无控制字符、无标签分隔符）。
- `desktop/main.cjs`、`desktop/preload.cjs`：受限 IPC `assets:previewTagChange`、`assets:applyTagChange`，preload 暴露 `api.assets.previewTagChange(change)`、`applyTagChange(change, revision)`。
- `src/Assets.jsx`：新增 `TagManager` 弹窗和「管理标签」按钮；全库重命名/合并/移除，先「核对影响」显示受影响数、最多 3 个文件名，合并显示重叠和最终数；取消或返回可修改，错误时清掉确认凭据并刷新标签；成功后刷新计数及筛选，已有条件跟随改名或合并，重复条件只保留一个，已不存在条件清除；无标签时管理按钮禁用。
- `src/assets.css`：标题可截断、全库管理控件与核对列表样式；960×640 无横向溢出。
- `tests/assets.test.mjs`：新增 5 项（24 标签上限内的原地重命名、原文件/缩略图/来源/提示词/相似签名和迁移包往返；合并重叠与去重、移除保留素材；非法名称和操作；相同数量但成员变化；真实 SQLite 触发器让第二条写入失败后整批回滚）。
- `tests/assets-desktop.mjs`：新增 3 条 PASS；在只显示 1 项的筛选与选择下重命名、无效名称、合并全库 3 项及 1 项重叠、960×640 截图、取消不改库、筛选跟随及清除；确认前新增暖色关联使旧确认失效并重新核对移除；重启和迁移包幂等导入保留最终标签。
- `package.json` / `package-lock.json`：0.14.0（lock 根与 packages[""] 同步）。`README.md`：版本号及 0.14.0 使用说明；`PLAN.md`：素材下一阶段标注与 0.14.0 验收章节。

## 已运行验证与真实结果

- 全程在独立检出副本 `test-results/pn014-15c3c7b/` 上构建和测试，副本的依赖复制自工作区，但只复制基线已跟踪文件和本次改动。模型文件 `desktop/inference.mjs` 与 `tests/inference.test.mjs` 使用基线版本。工作区原有且与 0.14.0 无关的两处未提交改动始终未暂存、未提交；收尾时从隔离副本恢复了这两份文件的原始字节。
- `npm.cmd run build`：通过（Vite 仅原有 lucide-react `"use client"` 非阻断警告）。`npm.cmd test`（Node v24.14.1）：172/172 通过、0 失败、0 跳过。日志在隔离副本 `test-results\pn014-15c3c7b\test-results\0.14.0-build.log`、`0.14.0-unit.log`；根目录保留精选截图 `test-results\assets-merge.png`。
- 开发版 `node tests/assets-desktop.mjs`：13 PASS、exit=0（隔离副本 `0.14.0-assets-dev.log`）。
- `npm.cmd run package:win`：0.14.0 构建成功，未配置签名（`0.14.0-package.log`），安装包与便携包已复制到根 `release/`，旧 `win-unpacked` 改名为 `win-unpacked-0.13.0`，当前根 `release/win-unpacked` 为 0.14.0；旧 0.7.x–0.13.0 包保留。根 `release/SHA256SUMS-0.14.0.txt`：Setup 113406637 字节 SHA-256 `ace572bacc77d629418ec1d15a41f46fbf5e5b7d46c40c575a055fb8437d97bb`；Portable 103176429 字节 SHA-256 `be02d348f87f42719772fb31b70bd0e63d64497e3c161437335a13843a0d274f`。根目录两件 EXE 已重新计算与校验文件一致。
- `npm.cmd run test:release`（隔离副本）：通过（`0.14.0-release.log`），app.asar 两份运行时清单 + 33 文件匹配源码与构建产物；Portable 0.14.0 和 Setup 0.14.0 各 22 个解包文件逐字节匹配运行版；提权辅助程序一致。未执行安装程序、未验正式代码签名或便携版启动。
- 打包版（在隔离副本设置 `PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe`，`PROMPTNEST_TEST_FLASH=1`）：素材 13 PASS（`0.14.0-assets-package.log`）；models 8 PASS、workflow 12 PASS、reuse 7 PASS、studio 1 PASS、layout 两个尺寸无溢出、desktop 2 PASS、structured 8 PASS、stream 7 PASS，八项关联回归均 exit=0（`0.14.0-models-package.log`、`0.14.0-workflow-package.log`、`0.14.0-reuse-package.log`、`0.14.0-studio-package.log`、`0.14.0-layout-package.log`、`0.14.0-desktop-package.log`、`0.14.0-structured-package.log`、`0.14.0-stream-package.log`）。

## 未完成事项与下一步第一条指令

1. 先执行 `git status --short --branch`、`git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main` 实时核对；功能与交接两次提交均已推送时不再重打包或重复提交。继续时从 PLAN「下一阶段」选择：真实云盘/HTTPS 部署、更多模型接口扩展或按需扩展素材检索。
2. 仍未验证：真实服务商、真实大素材库规模下的操作耗时和人工观感、浅色以外系统主题、全库标签操作的大量素材压力测试、安装包实际安装和签名。开发与打包验证使用合成素材和隔离临时资料库。
3. 全库管理按设计作用于整个本机库；当前多选只用于原「批量整理」，两者范围不同。合并和移除不能一键撤销；`rename` 不覆盖已有标签，必须用 `merge`。

## 关键约束与已排雷结论

- 全库操作不是当前筛选结果：即使只有一个可见素材，也按整库统计。预览只读；确认凭据绑定源标签名、目标名与所有相关素材的 ID/名称/源和目标标签归属；数量相同而成员变化会失效，不相关的素材变更不影响当前核对。
- `applyTagChange` 在同一写事务内重算并校验，批量更新只写 `tags` 和 `updated_at`，不改素材名称、文件、缩略图、来源、提示词、签名或其它标签。重命名/合并原地保留标签位置，合并后目标不重复；移除不改素材数量。查询、筛选与 `.pnas` 往返沿用 0.13.0 的约定。
- 原有 `applyTags` 入参和返回 `{updated}` 不变，无变化不写时间戳；共享事务路径保留原有校验/错误文案。`tagCounts` 去重计数不改变正常已去重标签数量。
- `newAssetTagName` 对空串/仅空白报「请填写新标签名」，超过 48 或带控制字符沿用单行校验，遇到逗号、顿号、分号或换行等分隔符报错，不会把多个名称拆分后误用；合并目标必须已存在，重命名不得覆盖已有标签，源和目标必须不同；空库或单标签时合并在界面不可用。
- 筛选状态：重命名/合并后，两个筛选中命中的条件同步到新名，若最终相同只保留主筛一项；移除使主筛回全部、副筛若同名则清除，若源不存在后都刷新。删除单个素材的旧行为未改；删除时若当前两个筛选条件变得相同，本版尚未统一去重，这是已知边界。
- IPC 新增方法必须同步 `desktop/main.cjs` handle 列表、`desktop/preload.cjs`；没有新运行时模块，因此 `package.json build.files` 与 `tests/release.mjs` 无需扩充。
- PowerShell 文档用 `[IO.File]::WriteAllText(...,[Text.UTF8Encoding]::new($false))` 写 UTF-8 无 BOM 和 LF。发布流程保持「发布 PromptNest <版本> <功能>」功能提交推 `origin/main` → 单独「交接注明 <版本> 功能提交与推送哈希」记录短及完整 SHA 后再次推送 → 实时核对；不要推送未归属的模型接口改动。
- 0.14.0 功能提交 `1208f7c`（`1208f7cfc4ac636173334938f36337154feefad1`）已推送 GitHub `origin/main`；本条交接更新随第二次提交记录。
- 0.13.0 及之前的发布记录已由本节取代；测试基线 172（0.13.0 的 167 + 5）。
