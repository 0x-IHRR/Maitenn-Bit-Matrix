# X 矩阵数据监控

面向 X（Twitter）内容矩阵运营的**本地化只读数据监控与分析看板**。

- **严格只读安全红线**：只读取公开账号与推文数据，不发帖、不点赞、不关注、不评论、不转发、不私信；不使用付费 X API，不存储账号密码，无浏览器自动化代码。
- **零 npm 依赖**：仅需 **Node >= 22.13**（直接复用内置 `node:sqlite`），无需 `npm install`，支持 macOS / Linux 本机常驻或云端轻量部署。
- **矩阵 / 对标严格隔离**：自有矩阵号与参考对标号在 KPI、大盘趋势、榜单和流量报表中严格分口径，绝不互相污染。

---

## 懒人一键部署（推荐）

解压项目后，直接把下面这段指令复制发给 Claude Code / Codex / Cursor / T3 Code 等 AI Agent 即可自动完成本机部署：

```text
请在当前已解压的 X 矩阵数据监控项目目录内，帮我完成本机部署与配置（严格只读采集）：
1. 确认当前目录包含 server.mjs 和 package.json，并检查 Node 版本须 >= 22.13（项目零 npm 依赖，无需 npm install）。
2. 检查并安装只读采集工具 twitter-cli（优先 pipx install twitter-cli，其次 uv tool install twitter-cli）。
3. 运行 twitter status --json 检查 X 会话是否已登录；若未登录，引导我在本机 Chrome 打开 https://x.com/login 登录只读观察号后再复测。
4. 运行 npm run launchd:install 安装并启动 macOS 后台常驻监控服务（127.0.0.1:8791，关闭终端也能开机自启运行）及每日定时抓取任务。
5. 如需接入当前 AI 客户端作为 MCP 分析工具，将当前目录的 mcp.mjs 注册为本地 stdio MCP Server。
6. 完成后打开本机看板确认运行正常（全程不要在聊天中打印任何密钥明文）。
```

---

## 核心功能与页面视图

服务启动后默认进入 **大屏** 视图，共包含 7 个页面路由：

| 视图 | 路由 | 核心能力 |
| --- | --- | --- |
| **大屏**（默认首页） | `#/screen` | 月度曝光 KPI 进度与日均需补口、7 天 / 30 天环比卡片、AI 运营简报、2×2 榜单与异常预警、粉丝/曝光趋势图（支持缩放拖拽） |
| **矩阵** | `#/matrix` | 自有矩阵与参考对标分区对照、24h 发帖时段相对增益热力图、互动结构拆解、粉丝净增曲线、单号下钻详情（`#/account/:handle`） |
| **单帖详情** | `#/post/:id` | 推文完整正文、多点采样曝光走势曲线、同号滚动中位倍数与爆款标记 |
| **流量** | `#/traffic` | 按上海时间统计的日报 / 周报 / 月报（仅统计自有矩阵），支持按库内快照一键重算，不触发外部抓数 |
| **日历** | `#/calendar` | 按月懒加载的每日发帖与曝光日历视图 |
| **名单** | `#/watchlist` | 4 态账号生命周期管理（活跃 / 养号 / 暂搁 / 归档）、新增账号后台异步探活回填、备注行内编辑、与 `watchlist.csv` 双向同步 |
| **系统** | `#/system` | 守护服务与采集通道体检、macOS 无终端开机自启开关、定时工作提醒、高级配置折叠区（MCP / KPI / Telegram / 独立 AI API）、一键导出脱敏诊断日志 |

> **统一数据口径说明**：页面上的「爆款」徽章仅对单帖或汇总浏览量超过 **20 万** 展示（数据层同时保留相对中位数的 5 倍爆款信号）；未获取到的指标始终展示「未获取」，不用 `0` 填充。

---

## 快速开始（手动部署）

### 1. 数据目录与配置

运行时数据默认存放在仓库外的用户主目录 `~/x-matrix-monitor-data`（避免污染 git 仓库）。可通过环境变量 `XM_DATA_DIR` 或复制 [config.example.json](config.example.json) 为 `config.json` 自定义：

- 数据目录必须位于仓库外，或位于本仓库被 `.gitignore` 忽略的 `data/` 目录下；直接指向源码目录会被拒绝启动。
- 目录内自动维护：`monitor.db`（WAL 模式 SQLite）、`access.key`（访问口令，权限 `600`）、`watchlist.csv`、`backups/`（每日自动增量备份，默认保留 14 份）、`plans/`、`raw/` 与配置文件（`kpi.json` / `telegram.json` / `ai.json` / `reminders.json`）。

### 2. 启动与停止

```bash
# 仅本机后台运行（默认监听 127.0.0.1:8791，可用 XM_PORT 修改）
npm run serve

# 前台运行（适合调试）
npm start

# 启动本机服务 + Cloudflare Quick Tunnel（公网临时访问，完整带口令链接写入数据目录 public-url.txt）
npm run ensure

# 停止本机服务与隧道
npm run stop
```

首次在浏览器打开时，在地址后附带 `access.key` 中的口令（`http://127.0.0.1:8791/?key=<KEY>`），服务端会下发 `HttpOnly` Cookie，之后即可直接访问。

### 3. macOS 后台常驻与定时抓取（launchd）

```bash
# 安装并启动：常驻守护 server.mjs + 每天 09:35 / 10:05 / 21:35 自动执行 sync
npm run launchd:install

# 卸载后台服务与定时任务
npm run launchd:uninstall
```

安装后也可以在看板 **系统页** 直接通过开关启停「后台无终端运行与开机自启」。

---

## 日常采集、提醒与报表命令

```bash
# 一键抓取并入库（按上海时间 09:30 / 10:00 / 21:30 档位自动补漏，完成后自动抽检搜索与推送增量告警）
npm run sync

# 强制立即抓取矩阵号（或对标号 --list benchmark）
node cli.mjs sync --list matrix --force

# 独立抽检账号在 X 默认搜索中的可见性（限流 / 阴影封禁排查）
npm run check-search

# Telegram Bot 配置与测试（凭证保存在数据目录 telegram.json，权限 600）
node cli.mjs notify --setup --token <BOT_TOKEN> --chat <CHAT_ID>
node cli.mjs notify --test
node cli.mjs notify --digest --dry-run

# 分步执行（生成计划 → 抓取原始响应 → 清洗入库）
node cli.mjs plan
node cli.mjs fetch
node cli.mjs ingest <run_id>

# 导出短剧周表（追加到 xlsx 与同名 csv）
node cli.mjs export drama-weekly [--out /path/短剧周数据.xlsx]

# 预置名单导入 / 历史数据导入 / 手动备份与恢复（恢复前先 npm run stop）
node cli.mjs import-seed
node cli.mjs ingest-legacy --dry-run <快照.json> [短剧周数据.xlsx]
node cli.mjs backup
node cli.mjs restore <备份文件路径>
```

如需用内置演示数据预览界面（建议指定独立临时目录，避免污染正式库）：

```bash
XM_DATA_DIR=/tmp/xm-demo node cli.mjs load-demo
XM_DATA_DIR=/tmp/xm-pages node cli.mjs load-pages-demo
XM_DATA_DIR=/tmp/xm-reports node cli.mjs load-reports-demo
```

---

## AI 分析与 MCP 接入

系统提供两种 AI 运营建议生成方式：

### 方式一：本地 MCP Server（推荐，免额外 API Key）

项目内置零依赖 MCP Server（[mcp.mjs](mcp.mjs)，stdio JSON-RPC 2.0），向 Claude Code / Codex / Cursor / T3 Code 暴露 **6 个工具**（5 个只读分析工具 + 1 个写回工具）：

- `get_matrix_overview`：读取自有矩阵总览、环比与曝光进度
- `get_account_detail`：读取单号走势、发帖与互动拆解
- `get_posting_heatmap`：读取 24h 发帖时段热力与最佳窗口
- `compare_benchmarks`：横向对比参考对标账号表现（严格隔离不污染自有口径）
- `get_anomalies_and_reports`：获取 4 维异常线索与周期复盘数据
- `save_briefing`：将 AI 分析结论写回大屏顶部「AI 运营简报」卡片

MCP 客户端配置示例（也可以直接在看板「系统 → 高级配置 → MCP 外部 AI 接入」中一键复制）：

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

### 方式二：独立 OpenAI-compatible AI API 模式

在看板 **系统 → 高级配置 → AI 分析接口配置** 中填入兼容 OpenAI Chat Completions 的 `Base URL`、`Model` 与 `API Key`（仅本机 `600` 权限保存，接口永不回显明文 Key），即可在页面内直接一键生成运营简报。

---

## 故障排查与测试

### 导出脱敏诊断日志

遇到任何采集或页面异常时，进入看板 **系统** 页最底部的「**故障排查与诊断日志**」，点击 **「复制脱敏诊断日志」** 或 **「下载诊断文件 (.txt)」**。报告包含运行环境、SQLite 表规模、采集通道状态、最近 10 次采集记录、后端报错尾部日志及本次会话捕获的前端异常，并已自动抹除所有访问口令、API Key、Telegram Token、Cookie 与本机用户目录路径，可直接附在 Issue 中排查。

### 运行自动化测试

```bash
npm test
```

测试套件涵盖数据表结构与事务、鉴权与跨站防护、只读安全红线（确保无任何写接口调用或私密仓库泄露）、补漏调度、纯转发/回复清洗、KPI 与缓存失效、MCP 协议握手、Telegram 增量推送及脱敏诊断日志。

---

## 目录结构

```text
.
├── cli.mjs               命令行入口（serve / stop / plan / fetch / sync / check-search / notify / export / backup）
├── server.mjs            本机 HTTP 看板服务、Cookie 鉴权、指纹缓存与 gzip 响应
├── mcp.mjs               零依赖 MCP Server（stdio JSON-RPC 2.0）
├── config.example.json   配置模板
├── adapters/             外部只读采集适配层（twitter-cli / xtools）
├── lib/                  核心业务模块（数据库、调度计划、采集入库、洞察指标、KPI、AI 简报、MCP、提醒、通知、运维诊断）
├── scripts/launchd.mjs   macOS launchd 常驻服务与定时任务管理脚本
├── seeds/                预置观察名单种子
├── templates/            短剧周表 xlsx 模板资源
├── web/                  前端静态资源（大屏 / 矩阵 / 单帖 / 流量 / 日历 / 名单 / 系统）
├── PRD/                  阶段性需求与设计文档归档
└── tests/                全量单元测试与安全红线测试
```

---

## 许可协议

遵循 MIT 许可，见 [LICENSE](LICENSE)。前端样式与部分工具函数最初借鉴自开源「麦田」项目。
