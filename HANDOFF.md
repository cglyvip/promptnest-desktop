# PromptNest 0.13.0 开发交接

## 当前总目标与验收标准

在 0.12.0 之上为「创作素材」增加更多检索维度与排序：素材排序（最新添加、最早添加、最近更新、按名称、文件从大到小、文件从小到大）、画面方向筛选（横向、纵向、方形）、多标签「同时包含标签」交集筛选，以及相似检索模式下的「最低相似度」输入。全部离线在本机 SQLite 完成。验收以 167 项单元回归、打包版素材端到端 10 条 PASS、其余打包版回归（models 8、workflow 12、reuse 7、studio 1、layout、desktop 2、structured 8、stream 7）、0.13.0 发行物逐文件一致性通过为准。

## 已完成改动清单

- `desktop/assets.mjs`：新增导出 `ASSET_ORIENTATIONS`（landscape/portrait/square）、`ASSET_SORTS`（newest/oldest/updated/name/largest/smallest）、`sortAssets(sort)` 返回确定性比较器（同日期/同大小按 id 稳定；未知值回退 newest；按名称用 `localeCompare(..., 'zh-CN')`）。`list(query)` 新增 `sort`、`orientation`、`tags`（数组，去重、最多 24 个、与 `tag` 取并集后要求全部命中即 AND）；`orientation` 按 width/height 判断，非法值回退不限；普通列表排序走 `sortAssets`；存在相似度（`signature` 或 `similarTo`）时仍按相似度从高到低并截 `limit`，普通 `sort` 不参与。
- `src/Assets.jsx`：新增状态 `sort`/`orientation`/`alsoTag`/`minSimilarity`；`refresh` 的默认筛选和 `useEffect` 依赖带上新参数；`alsoTag` 以 `tags: [alsoTag]` 传给 `assets.list`；相似模式下多出 `<label class="asset-min-sim">相似度 ≥ <input aria-label="最低相似度" type="number" min="0" max="100" step="1"/></label>`，`minSimilarity` 只在 `querySignature || similarTo` 时参与请求（空串不发、Number 后钳到 0–100）；`findSimilar`/`findSimilarTo` 时清空 alsoTag/orientation/minSimilarity，`clearSimilar` 清空 minSimilarity；新增控件 aria-label：`同时包含标签`、`画面方向`、`素材排序`、`最低相似度`；相似模式禁用「素材排序」下拉（title 说明相似结果按相似度排列）。
- `src/assets.css`：新增 `.asset-min-sim` 与 `.asset-min-sim input` 样式。
- `tests/assets.test.mjs`：+3 项，从 16 到 19：六种排序与未知值回退；方向筛选（三种 + 非法值）与 `tag`/`tags` AND、并列/重复/非法输入；`sortAssets` 纯函数确定性。
- `tests/assets-desktop.mjs`：新增 `wideSample()`（480×240 横向样例）、导入 `wide.png`，在真实窗口验证：`素材排序`按名称/最大/最新、`画面方向`横/纵/全部、给 wide 加「收藏，横图」标签后用 `按标签筛选=收藏` + `同时包含标签=横图` 收窄到 1 项、相似模式 `最低相似度=101` 无结果、`0` 恢复、清除相似后 `.asset-min-sim` 消失；重启/导入相关计数从 2 项改 3 项并更新名称断言。新增一条 PASS。
- `package.json` / `package-lock.json`：0.13.0（lock 两个根 version 字段同步）。README/PLAN：0.13.0 说明段、0.13.0 验收章节、下一阶段素材项标注已实现。

## 已运行验证与真实结果

- `npm run build`：通过（仅原有 lucide-react `"use client"` 非阻断警告）。
- `node --test tests/*.test.mjs`：167/167 通过，0 失败 0 跳过（`test-results/0.13.0-unit.log`；0.12.0 基线 164 + 3 新增）。
- 开发版 `node tests/assets-desktop.mjs`：10 条 PASS（`test-results/0.13.0-assets-dev.log`）。
- 打包 `npm run package:win`：0.13.0 成功，未配签名跳过（`0.13.0-package.log`）。Setup 113404583 字节 SHA-256 `190c23a7291e90168c5edcbba12b1f30aba1fdf6791498ea5fa1899c1cd3d368`；Portable 103174424 字节 SHA-256 `7bb2464d274abc2c89d14f783669f40c5f9a9dd8df267c9dd8a16e1bc2a40de3`；校验文件 `release/SHA256SUMS-0.13.0.txt`；旧 0.7.x–0.12.0 包保留。
- `node tests/release.mjs`：通过（`0.13.0-release.log`）：app.asar 2 份清单 + 33 个文件匹配源码与构建产物；Portable 0.13.0 与 Setup 0.13.0 各 22 个解包文件逐字节匹配运行版；提权辅助程序一致。
- 打包版（`PROMPTNEST_PACKAGE=release/win-unpacked/PromptNest.exe`）：`assets-desktop` 10 PASS（`0.13.0-assets-package.log`）；`models-desktop`、`creative-workflow` 12 PASS、`reuse-desktop` 7 PASS、`studio`、`layout`、`desktop` 2 PASS、`structured-desktop` 8 PASS、`stream-desktop` 7 PASS 全部 exit=0（`0.13.0-*-package.log`）。
- 960×640 素材页面截图已核（`test-results/assets-library.png`）：工具栏换行正常，无横向溢出。

## 未完成事项与下一步第一条指令

1. 先执行 `git status --short --branch` 与 `git ls-remote origin refs/heads/main` 实时核对，确认本轮 0.13.0 改动已提交并推送后，继续 PLAN「下一阶段」：真实云盘/HTTPS 部署、更丰富的相似检索（如按主色/明暗维度）或标签管理增强，任选其一立项。
2. 仍未验证：真实服务商/真实素材库规模下的检索性能与人工观感；新控件在浅色以外的系统主题下未专门检查；未做人工点选体验，只做自动化真实 Electron 窗口验证。
3. 相似模式下「素材排序」已禁用；方向、类型、标签筛选在相似模式下仍参与先过滤后计分。

## 关键约束与已排雷结论

- `assets.list` 原有调用行为不变：不传 `sort`/`orientation`/`tags` 时与 0.12.0 结果一致（默认 newest 按 created_at DESC, id）。未知 `sort`/`orientation` 不报错、回退默认；`tags` 非数组按空处理。
- 相似模式（`signature` 或 `similarTo`）下 `sort` 不生效，仍按 `score` 降序并 `limit`；`minSimilarity` 只在相似模式下生效（默认 0，钳 0–100）。普通模式下即使传 `minSimilarity` 也不影响结果（不在 `if (similarity)` 分支里）。
- 多标签是 AND（`requiredTags.every`），不是 OR；`tag` 与 `tags` 合并去重后一起要求。`tags` 最多取 24 个、非字符串过滤掉。
- 方向判定用数据库里已存的 width/height（不是 EXIF 旋转后的方向）；横=width>height，纵=width<height，方=equals。
- `sortAssets` 按名称使用 `localeCompare(right.name,'zh-CN')`，中文名排序以实际 locale 结果为准（测试里丙-方、甲-竖、乙-宽）；同日期/同大小按 id 升序稳定。
- 前端 `minSimilarity` 用 `''` 表示未填；Number('abc') 是 NaN 时请求不带该字段（`Number.isFinite` 判断），不会报错。
- PowerShell 写中文文档用 `[IO.File]::WriteAllText(..., UTF8Encoding($false))` 且 `ReadAllLines` 读行，注意 bash 壳传错会 exit 255。`package:win` 需把 `E:\AI-code\DevEco Studio\tools\node` 加入 PATH，`npm.cmd` 不在默认 PATH。
- 0.13.0 功能与本文档提交 `4022023`（已推送至 origin/main，`4022023c950f43b77b7072c4dad0a689b84e82ed`）。
- 单元测试基线：0.13.0 为 167（0.12.0 的 164 + 3）。`tests/assets-desktop.mjs` 的样例由 ffmpeg 生成；新增的 wideSample 为 480×240 横向。