# X 矩阵数据监控

只读公开 X 数据的矩阵监控系统。不发帖，不点赞、关注、评论、转发或私信；不使用付费 X API，不存账号密码，无浏览器自动化代码。

零 npm 依赖，只需要 Node >= 22.13（内置 SQLite），支持 macOS 与 Linux 本机或云端部署。

> **懒人一键部署（复制发给 Claude / Codex / Cursor / Antigravity 等 AI Agent 自动装好）**：
>
> ```text
> 请帮我部署并配置本机 X 矩阵数据监控看板（严格只读采集）：
> 1. 克隆仓库（如尚未拉取）：git clone https://github.com/0x-IHRR/Maitenn-Bit-Matrix.git && cd Maitenn-Bit-Matrix
> 2. 检查 Node 版本须 >= 22.13（项目零 npm 依赖，无需 npm install）。
> 3. 检查并安装只读采集工具 twitter-cli（优先 pipx install twitter-cli，其次 uv tool install twitter-cli）。
> 4. 运行 twitter status --json 检查 X 会话是否已登录；若未登录，引导我在本机 Chrome 打开 https://x.com/login 登录只读观察号后再复测。
> 5. 运行 npm run launchd:install 安装并启动 macOS 常驻监控服务（127.0.0.1:8791）及每日定时抓取任务。
> 6. 如需接入当前 AI 客户端作为 MCP 分析工具，将仓库根目录的 mcp.mjs 注册为本地 stdio MCP Server。
> 7. 完成后打开本机看板确认运行正常（全程不要在聊天中打印任何密钥明文）。
> ```

## 快速开始（本机 / 云端）

### 1. 数据目录

默认放在仓库外的用户主目录：`~/x-matrix-monitor-data`（避免污染 git 仓库）。可通过环境变量 `XM_DATA_DIR` 或复制 `config.example.json` 为 `config.json` 修改 `dataDir`。

数据目录必须位于仓库外，或位于本仓库已被 `.gitignore` 隔离的 `data/` 下；直接指向仓库根或源码目录会被拒绝启动。

目录内自动生成（不进 git）：

| 路径 | 内容 |
|---|---|
| `monitor.db` | SQLite 数据库 |
| `access.key` | 访问口令（权限 `600`，首次生成后固定） |
| `public-url.txt` | 带 `?key=` 的完整公网链接（开启隧道时写入，权限 `600`） |
| `tunnel.json` | 不含密钥的隧道基址与更新时间 |
| `raw/` `plans/` `feeds/` `inbox-b/` `backups/` | 抓取计划、原始响应、清洗输出与每日自动备份 |
| `server.pid` `tunnel.pid` `cloudflared.log` | 运行时进程与隧道日志 |

### 2. 启动与停止

仅本机访问（默认监听 `127.0.0.1:8791`，可用 `XM_PORT` 修改）：

```bash
npm run serve
# 等价于 node cli.mjs ensure-server --no-tunnel
```

前台运行（适合调试）：

```bash
npm start
# 等价于 node server.mjs
```

如需通过 Cloudflare 快速隧道提供公网访问，先安装 `cloudflared`（macOS：`brew install cloudflared`；Linux：下载官方二进制到 `/usr/local/bin/cloudflared`），再运行：

```bash
npm run ensure
# 等价于 node cli.mjs ensure-server
```

停止后台服务与隧道：

```bash
npm run stop
# 等价于 node cli.mjs stop
```

### 3. 打开页面

- 本机访问：读取数据目录里的 `access.key`，在浏览器打开 `http://127.0.0.1:8791/?key=<密钥>`。
- 隧道访问：使用 `public-url.txt` 中的完整链接打开一次。

首次通过 `?key=` 校验后会种下 `HttpOnly` Cookie（`xm_key`）并跳转到 `/`，地址栏不再保留密钥。未带密钥或密钥错误统一返回 `401`（需要访问口令），仅允许 `127.0.0.1` / `localhost` 与当前隧道主机名访问，全站返回 `X-Robots-Tag: noindex, nofollow`。

## 页面能力

- **矩阵（`#/matrix`）**：账号名称主显（右上角可切换「显示账号 ID」）、`当天 / 近 7 天 / 近 30 天` 统计范围切换、顶部 4 格汇总与表尾合计、赛道彩色分组胶囊、**藏‰（每千次浏览收藏数）**、深互动占比、**#标签率**、异常/限流标签（`搜索不可见` / `疑似限流` / `突击连发`）、浏览与发帖趋势图、账号与赛道对比、**24 小时红热力图 / 6 档发帖时段矩阵**（支持按全部/矩阵号/对标号与全语种/中文/英文交叉筛选），以及顶部常态化算法权重备忘条与「明日运营建议」卡片槽位（读 `briefing.json`）。
- **单号分析（`#/posts/<handle>`）**：点击任意账号进入，展示单号 30 天汇总、带**滚动中位基线**的单帖浏览走势、浏览量×互动率四象限、互动构成条（评/转/藏/赞）与单号时段热力矩阵。
- **流量（`#/traffic`）**：按上海时间统计的日报（昨日）、周报（上周一至本周一）、月报（上月 1 日至本月 1 日），点击「生成」按库内快照重算，不触发外部抓数。
- **名单（`#/watchlist`）**：管理矩阵号与对标号（添加、启停、移出），数据库与 `watchlist.csv` 双向同步，冲突时以数据库为准并保留 `watchlist.conflict-*.csv`。
- **系统（`#/system`）**：查看额度、最近运行记录、失效账号、冲突副本与数据提醒。

爆款徽章在页面上只对浏览量超过 20 万的帖子/汇总展示（数据层同时保留相对中位数计算）。未获取的数值保持「未获取」，不用 `0` 填充。

## 日常数据流

一键抓取并入库（按上海时间 09:30 / 10:00 / 21:30 自动补漏档，通过本机只读 `twitter` CLI 拉取并清洗入库）：

```bash
npm run sync
# 强制立即抓矩阵号：node cli.mjs sync --list matrix --force
# 独立抽检账号在 X 默认搜索的可见性：npm run check-search
# 配置并测试 Telegram Bot 推送（新评论 / 爆款 / 异常提醒，凭证存数据目录 telegram.json 权限 600）：
# node cli.mjs notify --setup --token <BOT_TOKEN> --chat <CHAT_ID>
# node cli.mjs notify --test
# node cli.mjs notify --digest --dry-run
```

## 接入 MCP（供外部 AI Agent 分析与写回运营建议）

项目内置零依赖 MCP Server（`mcp.mjs`，stdio JSON-RPC 2.0），直接复用统一数据口径，向 Claude Code / Codex / Cursor / T3 Code 暴露 5 个只读分析工具（`get_matrix_overview`、`get_account_detail`、`get_posting_heatmap`、`compare_benchmarks`、`get_anomalies_and_reports`）与 1 个写入工具（`save_briefing`，写回主页顶部「明日运营建议」卡片）。

MCP 客户端配置示例：

```json
{
  "mcpServers": {
    "x-matrix-monitor": {
      "command": "node",
      "args": ["/path/to/BT-MultiMedia/mcp.mjs"],
      "env": {
        "XM_DATA_DIR": "/Users/<you>/x-matrix-monitor-data"
      }
    }
  }
}
```

分步执行：

```bash
# 1. 生成抓取计划
node cli.mjs plan

# 2. 按计划调用只读 twitter CLI 落盘到 raw/<run_id>/（也可用其他外部工具替代这一步）
node cli.mjs fetch

# 3. 清洗入库（滤掉纯转发和回复评论者，保留原创/引用/自我回复串）
node cli.mjs ingest <run_id>

# 4. 导出短剧周表（追加到短剧周数据.xlsx 及同名 csv）
node cli.mjs export drama-weekly [--out /path/短剧周数据.xlsx]
```

macOS 本机开机自启与定时抓取（每天 09:35 / 10:05 / 21:35 自动执行 `sync`，常驻守护 `server.mjs`）：

```bash
npm run launchd:install
# 卸载：npm run launchd:uninstall
```

其他常用命令：

```bash
# 预置名单导入（不覆盖已有账号）
node cli.mjs import-seed

# 历史快照导入（先 --dry-run 试运行再正式导入）
node cli.mjs ingest-legacy --dry-run 快照.json 短剧周数据.xlsx
node cli.mjs ingest-legacy 快照.json 短剧周数据.xlsx

# 手动备份与恢复（恢复前先 npm run stop）
node cli.mjs backup
node cli.mjs restore <备份文件路径>

# 载入假数据预览页面（建议指到临时 XM_DATA_DIR）
XM_DATA_DIR=/tmp/xm-demo node cli.mjs load-demo
XM_DATA_DIR=/tmp/xm-pages node cli.mjs load-pages-demo
XM_DATA_DIR=/tmp/xm-reports node cli.mjs load-reports-demo
```

服务运行时每分钟检查一次，确保上海时间当天存在一份备份，默认保留 14 份（可用 `XM_BACKUP_KEEP` 或 `config.json` 的 `backupKeep` 调整）。

## 测试

```bash
npm test
```

## 目录结构

```text
.
├── cli.mjs               命令行入口（ensure-server / stop / plan / fetch / sync / check-search / notify / export / backup）
├── server.mjs            HTTP 服务与鉴权接口
├── mcp.mjs               零依赖 MCP Server（stdio JSON-RPC 2.0）
├── config.example.json   配置模板
├── adapters/             外部源适配层（xtools / 本机只读 twitter CLI）
├── lib/                  数据库、计划、抓取、入库、统一洞察口径、复盘报表、短剧周表、名单同步、通知、MCP 工具
├── scripts/launchd.mjs   macOS launchd 常驻服务与定时抓取安装脚本
├── seeds/                预置观察名单
├── src/access.mjs        预留的 Cloudflare Access 校验函数（未启用）
├── templates/            短剧周表 xlsx 模板
├── web/                  前端静态资源（矩阵 / 单号分析 / 流量 / 名单 / 系统）
└── tests/                全量单元测试与红线测试
```

界面与部分纯函数最初复用自开源「麦田」项目，遵循 MIT 许可，见 [LICENSE](LICENSE)。
