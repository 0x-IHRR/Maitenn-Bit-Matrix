# 需求文档：清理旧本地比特线、扁平化主仓并适配本机部署

日期：2026-12-03

## 背景与目标

本仓库此前同时存在两套独立系统：依赖本地比特浏览器 Local API 的旧工作台（原根目录 `src/`）与只读公开 X 数据的监控系统（原 `x-matrix-monitor/`）。旧方案受限于本地浏览器环境，决定彻底移除旧方案（不留底、不打归档 tag），将公开数据监控系统直接提升至仓库根目录，并补齐 macOS 本机部署与进程管理能力。

## 范围与需求

1. **移除旧本地比特线**
   - 删除原根目录 `src/`、`tests/`、`scripts/`、`docs/`、`PRD.md`、`agent-install.md`、`config.example.json`、`README.md`、`package.json`、`LICENSE`。
   - 不创建归档分支或归档 tag；未追踪的本地旧 `data/` 目录不做物理删除，避免误伤历史本地文件。
2. **仓库扁平化**
   - 将原 `x-matrix-monitor/` 下的全部源码、测试、种子名单、模板与静态资源直接移动到仓库根目录，移除 `x-matrix-monitor/` 目录。
   - 合并 `.gitignore`，确保 `access.key`、`public-url.txt`、`tunnel.json`、`*.pid`、`*.db*`、`config.json`、`data/` 不进仓库。
   - 更新 `package.json`，提供 `start`、`serve`、`ensure`、`stop`、`test` 脚本。
3. **安全数据目录与默认路径适配**
   - `DEFAULT_DATA_DIR` 从 Linux 专用 `/workspace/x-matrix-monitor-data` 调整为跨平台用户主目录 `~/x-matrix-monitor-data`（通过 `XM_DATA_DIR` 或 `config.json` 仍可覆盖）。
   - `assertSafeDataDir` 适配单项目仓库根：允许仓库外部任意目录及仓库内已被 `.gitignore` 隔离的 `data/` 目录；禁止直接写入仓库根目录或其他源码目录。
4. **macOS 本机进程管理修复**
   - `cli.mjs` 的 `commandOf(pid)` 优先读取 `/proc/<pid>/cmdline`，在无 `/proc` 的系统（如 macOS）回退到 `ps -p <pid> -o command=`，保证 `ensure-server` 二次幂等识别与 `stop` 正常停止服务和隧道进程。
5. **文档同步与验证**
   - 更新 `README.md` 与 `config.example.json`，移除旧子目录路径与 PR #15 已删除的界面文案描述，补充本机启动步骤。
   - 全量测试 `npm test` 100% 通过。
   - 执行双轴 `$code-review`（Standards + Spec）。
   - 在本机以 `npm run serve`（`127.0.0.1:8791`）完成部署并验证健康检查接口返回 200。

## 约束（红线保持不变）

- 只读公开数据，禁止引入任何发帖、互动、私信、付费 X API 或浏览器控制调用（由 `tests/redline.test.mjs` 守卫）。
- 密钥 `access.key` 与完整访问链接 `public-url.txt` 权限保持 `0600`，不打印到标准输出，不进 git。

## 增量需求：本机只读抓取闭环与 launchd 定时调度

1. 新增 `adapters/b-twitter-cli.mjs` 与 `lib/fetch.mjs`，仅白名单允许只读子命令 `user`、`user-posts`、`tweet`，按 `plans/<run_id>.json` 拉取公开账号与帖子 JSON 写入 `raw/<run_id>/`，无缝接入既有 `ingestRun`。
2. `cli.mjs` 新增 `fetch` 与 `sync`（串联 `plan → fetch → ingest`），`lib/config.mjs` 自动解析 `XM_TWITTER_BIN` 或 `~/.local/bin/twitter`。
3. 新增 `scripts/launchd.mjs`，在 macOS 安装/卸载两个 LaunchAgent：常驻 `server.mjs`（`KeepAlive`）与每日 `09:35`、`10:05`、`21:35` 自动执行 `cli.mjs sync`。

## 增量需求：方案 A（名称主显、ID 隐藏开关、周期汇总与 4 张决策图）

1. `lib/ingest.mjs` 在 `display_name` 为空时自动回填采集到的 X 主页昵称并同步 `watchlist.csv`，不覆盖手工名称；`lib/plan.mjs` 与 `lib/fetch.mjs` 将首次拉帖窗口放宽到 30 天（最多 60 条）。
2. `lib/matrix-query.mjs` 与 `server.mjs` 新增 `matrixViews`（`当天 1d / 近 7 天 7d / 近 30 天 30d`），包含全盘汇总、赛道分组汇总与趋势序列；`loadPosts` 扩至 30 天并附带账号名称与单帖互动率。
3. `web/editorial.js` 与 `web/app.js` 升级：
   - 矩阵页与帖子/流量页主显账号名称，新增「显示账号 ID」开关（默认隐藏 `@handle` 并持久化）。
   - 矩阵页新增周期切换、顶部 4 格汇总卡、表尾「合计」行、`浏览与发帖趋势` 图、`账号与赛道对比` 图。
   - 单号页新增 4 格单号汇总、`单帖浏览走势` 图、`浏览量 × 互动率四象限` 散点图。

## 增量需求：阶段 1（发帖时段热力矩阵、限流双层打标、深互动与 UI 辨识度升级）

1. 新增统一数据口径引擎 `lib/insights.mjs`（为阶段 3 MCP 直接复用）：
   - 6 档上海时间发帖时段（`00–06 / 06–09 / 09–12 / 12–18 / 18–22 / 22–24`）× 工作日/周末单帖浏览中位数与最佳时段识别。
   - 深互动占比（评论+转发+引用+收藏 占总互动比）与近 10 帖滚动浏览中位基线。
   - 双层异常打标：`搜索不可见`（`twitter search --from <handle> -t latest -n 1 --json` 抽检入库 `watchlist.search_visible`）、`疑似限流`（近 30 天 ≥5 帖且中位数 ≥500 时，连续 3 帖跌破中位数 20% 且 <500）、`突击连发`（断更 ≥3 天后单日发 ≥6 帖）。
   - `briefing.json` 读写（首页顶部「明日运营建议」卡片槽位，无文件时隐藏）。
2. `web/mt.css`、`web/editorial.js`、`web/app.js` 升级：顶部常态化算法权重微备忘条（可收起）、赛道彩色胶囊、异常语义色标、矩阵页发帖时段热力矩阵（支持切全部/矩阵号/对标号）、单号页叠加橙色滚动中位基线 + 互动构成条 + 单号时段热力矩阵。

## 增量需求：口径补完（藏‰ / #标签率 / 24 小时红热力）与 Telegram Bot 推送

1. `lib/insights.mjs` 与 `lib/matrix-query.mjs` 补齐：`bookmarkPermille`（每千次浏览收藏数，藏‰）、`detectLang`（中/英文语种识别）、`hashtagRate`（#标签使用率）、`buildHourlyHeatmap`（24 小时 × 工作日/周末红热力矩阵，支持按 全部/矩阵号/对标号 与 全语种/中文/英文 交叉筛选）。
2. 新增 `lib/notify.mjs` 与 `cli.mjs notify`：零依赖接入 Telegram Bot API，配置保存在 `<dataDir>/telegram.json`（权限 `0600`，不进 git）或环境变量 `XM_TG_BOT_TOKEN` / `XM_TG_CHAT_ID`。
3. 推送严格去重（`<dataDir>/notify-state.json`），仅推主力号 **新评论提醒**、**破万/20万爆款起飞**、**新出现的封禁/疑似限流/突击连发告警** 及 **每日精简简报**，`sync` 完成后自动触发。

## 增量需求：阶段 3（零依赖 MCP Server 与首页 AI 运营建议闭环）

1. 新增 `mcp.mjs` 与 `lib/mcp-tools.mjs`（标准 JSON-RPC 2.0 over stdio，零 npm 依赖），复用 `lib/matrix-query.mjs`、`lib/insights.mjs`、`lib/reports.mjs` 与 `lib/notify.mjs`。
2. 暴露 6 个工具：`get_matrix_overview`、`get_account_detail`、`get_posting_heatmap`、`compare_benchmarks`、`get_anomalies_and_reports`、`save_briefing`。
3. 外部 Agent 通过 MCP 读取真实矩阵与对标数据后，调用 `save_briefing` 写回 `<dataDir>/briefing.json`，监控主页顶部自动展示「明日运营建议」卡片。





