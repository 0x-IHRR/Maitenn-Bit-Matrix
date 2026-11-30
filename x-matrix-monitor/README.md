# X 矩阵数据监控

第①步：骨架和部署。页面能打开，但是空的。不拉数，不改名单，不算复盘。

只读公开数据。不发帖，不点赞、关注、评论、转发或私信。不做反检测，不控制多个账号，不绕过平台限制。不用付费 X API。不存密码。这里没有比特浏览器的代码。

界面和一部分纯函数从本仓库的麦田模块复制而来，按 MIT 使用，许可见 [LICENSE](LICENSE)。复制之后不再引用原来的文件，也不和 `matrix.db` 或麦田进程共用数据。

## 在云端电脑上部署

目标是一台 Linux 云端电脑。正式使用不要放在 Mac 上。需要 Node。方案写的是 Node 24；这套代码只用 Node 自带模块，在 Node 22 上也能跑。没有 npm 依赖，不用 `npm install`。

### 1. 代码放哪

就在本仓库的 `x-matrix-monitor/`。不要另建仓库，也不要改这个目录以外的文件。

```bash
cd /path/to/Maitenn-Bit-Matrix/x-matrix-monitor
```

### 2. 数据目录

默认是 `/workspace/x-matrix-monitor-data`。里面会有：

| 路径 | 内容 |
|---|---|
| `monitor.db` | SQLite。第①步只建表 |
| `access.key` | 访问密钥。权限 `600`。第一次启动时生成，之后一直用同一把 |
| `public-url.txt` | 带 `?key=` 的完整链接。权限 `600` |
| `tunnel.json` | 不含密钥的基址和更新时间 |
| `raw/` `inbox-b/` `backups/` | 空目录，留给后面的步骤 |
| `server.pid` `tunnel.pid` `cloudflared.log` | 运行时文件 |

这些都不进 git。

如果算出来的数据目录落在本 git 仓库里面、又不在 `x-matrix-monitor/` 里，程序会拒绝启动。这样不会写进麦田自己的 `data/`。当前这台云端电脑的 `/workspace` 指向仓库根，直接用默认路径就会被拒绝。请指到仓库外面，或者指到本目录里的 `data/`（已被 gitignore）：

```bash
sudo mkdir -p /var/lib/x-matrix-monitor-data
sudo chown "$USER" /var/lib/x-matrix-monitor-data
export XM_DATA_DIR=/var/lib/x-matrix-monitor-data
```

这台机器若不能写 `/var/lib`：

```bash
export XM_DATA_DIR="$PWD/data"
```

也可以把 `config.example.json` 复制成 `config.json` 再改 `dataDir`。`config.json` 不进 git。不要把密钥写进配置。

### 3. 安装 cloudflared

一个二进制文件，不是 npm 包，也不需要 Cloudflare 账号。

```bash
curl -fsSL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
install -m 755 /tmp/cloudflared /usr/local/bin/cloudflared
cloudflared --version
```

不在默认路径时：

```bash
export XM_CLOUDFLARED=/usr/local/bin/cloudflared
```

### 4. 启动

```bash
cd /path/to/Maitenn-Bit-Matrix/x-matrix-monitor
export XM_DATA_DIR=/var/lib/x-matrix-monitor-data
node cli.mjs ensure-server
```

这条命令会：

1. 数据目录不存在就建好，权限 `700`。
2. 没有 `access.key` 就用 32 字节随机数生成一把（`base64url`，大约 43 个字符），权限 `600`。已有的钥匙不会换。
3. `127.0.0.1:8791` 上如果还没有本服务，就拉起。只监听这个地址。配置里写成别的地址也会被忽略。
4. 拉起 `cloudflared` 快速隧道（`*.trycloudflare.com`）。
5. 把带密钥的完整链接写入 `public-url.txt`，把不含密钥的基址写入 `tunnel.json`。

标准输出只提示文件路径，不打印密钥。基址和上次不同时，请私下把 `public-url.txt` 里的整段链接发给方正，不要发到群里，不要贴到 issue，也不要提交到仓库。

服务或隧道已经在跑时，再执行一次不会另开进程，也不会把隧道重启（避免网址无故变化）。

只在本机看页面、先不开隧道：

```bash
node cli.mjs ensure-server --no-tunnel
```

或者：

```bash
XM_DATA_DIR=/var/lib/x-matrix-monitor-data node server.mjs
```

`node server.mjs` 不会打开公网隧道。

端口默认 `8791`，避开麦田的 `8790`。要改的话设置 `XM_PORT`。

### 5. 停止

```bash
XM_DATA_DIR=/var/lib/x-matrix-monitor-data node cli.mjs stop
```

只结束这个数据目录里记下的页面进程和隧道进程。命令行对不上的进程不会动。

### 6. 打开

用 `public-url.txt` 里的链接打开。第一次会校验 `?key=`，通过后种下名为 `xm_key` 的 cookie（`HttpOnly`、`SameSite=Lax`、`Path=/`；从隧道的 https 地址进来时还有 `Secure`），再跳到 `/`，地址栏里不再带着密钥。之后靠 cookie。

不带密钥，或密钥不对，一律是 401，页面上写「需要访问口令」。静态文件和接口也一样。

快速隧道的主机名在进程重启、机器换新或隧道重连之后会变。旧链接随即失效，要用新的带 `?key=` 的链接再开一次。密钥本身不变。

服务只接受两类 Host：`127.0.0.1` / `localhost`，以及 `tunnel.json` 里当前这个隧道主机名。别的主机名是 403。跨站请求也是 403。

全站带 `X-Robots-Tag: noindex`。

## 现在能看到什么

四个空页面：

- **矩阵**：还没有观察账号。粉丝、发帖、浏览留空，不用 0 填。
- **流量**：日 / 周 / 月的位置在，生成按钮是停用的，不会拉数。
- **名单**：空表。这一步不能增删。
- **系统**：数据源 A/B/C 都还没跑。写明主页访问和链接点击是「公开数据不可得」。已登录时可以看到不含密钥的隧道基址。

顶栏的灯是「数据源 A / B / C」，不是麦田原来的比特接口灯。

## 第②步：计划文件和原始响应

程序不调用 X。外部工具读计划文件，把每次公开读取的原始 JSON 存下来，再交给 `ingest`。

```bash
node cli.mjs plan --list matrix --day-left 900
node cli.mjs ingest <计划里的 run_id>
```

`--list` 可以是 `matrix` 或 `benchmark`。不写时，只在上海时间 09:30、10:00、21:30 之后的 45 分钟里生成本轮该跑的那一份。`--day-left` 和 `--minute-left` 也可以写在数据目录的 `quota.json`。`day_left - 预计调用 < 100` 时动作为 `skip`，调用列表是空的。分钟额度不够时动作是 `wait`。

计划文件在 `<数据目录>/plans/<run_id>.json`，并复制为 `plans/latest.json`。格式 `x-plan/v1`：

- `action`：`run`、`wait` 或 `skip`
- `calls[]`：按顺序执行。`call` 是 `get_users_by_usernames`、`get_users_posts` 或 `get_posts_by_ids`
- `calls[].save_as`：这一次响应的文件名
- `calls[].args`：用户名、`exclude: ["retweets"]`、`since_id` 或 `start_time`（第一次往前 8 天）、`max_results: 25`、`max_pages: 4`。还没有 `user_id` 时，帖子调用的 `id` 为空，`id_from` 指向上一次用户查询
- `skipped_accounts`：格式不是 `^[A-Za-z0-9_]{1,15}$` 的 handle，不会出现在任何 `usernames` 里
- `limits.interval_seconds` 是 3。封禁、查无此人、受保护、已标记失效的号只出现在用户查询里，不再拉帖

原始响应写到 `<数据目录>/raw/<run_id>/`。内容就是公开接口的 JSON：用户响应用 `data[]` / `errors[]`，帖子响应用 `data[]`、`public_metrics`、`referenced_tweets`、`conversation_id`、`in_reply_to_user_id`。第一页用 `save_as`，后面的页写成 `02-2.json`、`02-3.json`、`02-4.json`。不要把密钥写进这些文件。

`ingest` 把它们收成 `x-feed/v1`（在 `feeds/<run_id>.json`），只把原创、引用和自我回复串写入 `posts`。回复评论者记在 `dropped.reply_to_commenters`。纯转发丢掉。一个号失败不会让整批停掉。

矩阵页读的是这些已经入库的快照。要看夹具数据：

```bash
export XM_DATA_DIR=/tmp/xm-demo
node cli.mjs load-demo
node cli.mjs ensure-server --no-tunnel
```

然后用 `access.key` 打开 `http://127.0.0.1:8791/?key=密钥`。夹具里的粉丝和帖子不是现场拉到的。

## 第③步：名单

矩阵号和对标号在同一张 `watchlist` 表里。页面可以添加、停用和移出。移出要再确认一次，历史不删，只标成已移出。

数据库是唯一记录。`<数据目录>/watchlist.csv` 的列是 `handle,list,group,display_name,enabled,note`。页面一改就重新导出（先写临时文件再改名）。`plan` 和页面服务每 60 秒会看 CSV 的哈希：只有文件变了，就导回表里，`updated_by=csv`。文件和表都变了，以表为准，另一份存成 `watchlist.conflict-<时间>.csv`，系统页会提示。

新库第一次打开时，会从 `seeds/watchlist.csv` 写入预置号。也可以随时执行 `node cli.mjs import-seed`，已经在表里的不会覆盖。代码按文件里的行导入，不把账号个数写死。

计划文件里的 `schedule` 是上海时间：矩阵 `09:30` 和 `21:30`，对标 `10:00`。不带 `--list` 时，当天已经到点、还没有成功或半成功记录的档都会补上。09:30 没跑成、过了 10:00 才跑时，这一轮同时拉矩阵号和对标号，矩阵号排在前面。额度扣掉预留的 100 次之后不够两份一起跑，就只跑矩阵号，对标号记在 `deferred`，这一轮不把对标档标成已完成。21:30 漏掉时同样先补矩阵号。带 `--list` 仍然只跑指定的那一份。查无此人且已经有编号的号，计划里会多一次 `get_users_by_id`；查到新名字就改 handle、重写 CSV，并在数据提醒里说明。

## 第④步：矩阵页和系统页

矩阵页每一格数字旁边都有来源和数据时间。来源 A 是公开接口，B 是备用 CLI。矩阵快照超过 18 小时、对标超过 36 小时，来源改显示 C 缓存。没有取到的数写「未获取」，不用 0 填。取到的 0 仍显示 0。

爆款有两块标：浏览超过 20 万；或者达到该号近 28 天其他保留帖浏览中位数的 5 倍，并且不少于 5000。刚好 20 万不算第一条。没有中位数时第二条不算。点账号进 `#/posts/<handle>` 看每条帖的浏览、赞、转、评、引用、收藏和爆款标。

系统页读额度、最近运行、失效账号、`watchlist.conflict-*.csv` 和数据提醒。主页访问、链接点击仍是「公开数据不可得」。

看这三页的假数据：

```bash
export XM_DATA_DIR=/tmp/xm-pages
node cli.mjs load-pages-demo
node cli.mjs ensure-server --no-tunnel
```

假数据不是现场拉到的。`load-demo` 仍是第②步的七个号夹具，和这一份分开。

## 第⑤步：日报、周报、月报和短剧周表

流量页的「日 / 周 / 月」各点一下打开对应报告。点「生成」只按库里已经清洗的帖和粉丝快照重算，不会去拉数。入库之后也会重算当前这三档。周期用上海时间：日报是昨天，周报是上周一 00:00 到本周一 00:00，月报是上个月 1 日到本月 1 日。结束时刻不算在内。

页面上爆款分成「爆款(>20万)」和「爆款(相对中位数)」。没有开始快照时涨粉写「无快照」。没取到的浏览写「未获取」。周报和月报多一列每帖浏览中位数。主页访问、链接点击仍是公开数据不可得。转化先不做。问题分析和调整措施留空，不自动编写。

短剧周表只收分组是「短剧」的号：

```bash
node cli.mjs export drama-weekly
node cli.mjs export drama-weekly --out /path/短剧周数据.xlsx
```

不写 `--out` 时，文件在数据目录的 `短剧周数据.xlsx`，旁边有同名的 csv。也可以在配置里写 `dramaSheet`，或设置 `XM_DRAMA_SHEET`。已有的行不改，只追加这一周还没有的号。周表「爆款(>20万)」只算浏览超过 20 万，写「否」或「是（N）」。

周报列：周期(统计窗口)、账号、当前粉丝量、实际周浏览量、实际周涨粉量、实际发布数量、当周曝光最高发布链接、浏览量、点赞、转发、评论、收藏、爆款(>20万)、问题分析、调整措施。

粉丝快照列：date、time、account、user id、followers。日期和时间是上海时间。

看这三份报告的假数据：

```bash
export XM_DATA_DIR=/tmp/xm-reports
node cli.mjs load-reports-demo
node cli.mjs ensure-server --no-tunnel
```

## 日常运行

在数据目录已经设好、服务已经用 `ensure-server` 拉起来之后，每天的顺序是：

```bash
cd /path/to/Maitenn-Bit-Matrix/x-matrix-monitor
export XM_DATA_DIR=/var/lib/x-matrix-monitor-data
node cli.mjs plan --day-left 900
# 外部工具按 plans/latest.json 去读公开数据，把原始 JSON 放到 raw/<run_id>/
node cli.mjs ingest <run_id>
```

不带 `--list` 的 `plan` 会补上当天已经到点、还没有成功记录的矩阵档和对标档，矩阵号在前。额度不够时只跑矩阵号。

页面上的「生成」只重算日报、周报、月报，不拉数。短剧周表：

```bash
node cli.mjs export drama-weekly
```

服务每个小时会看一眼：上海时间的今天如果还没有备份，就在 `backups/` 写一份。默认留 14 份，配置项 `backupKeep` 或环境变量 `XM_BACKUP_KEEP` 可以改。也可以随时手动备一份：

```bash
node cli.mjs backup
node cli.mjs restore backups/monitor-2026-11-30T090000.db
```

恢复之前要先 `node cli.mjs stop`。恢复会换掉 `monitor.db`，并清掉旁边的 wal 文件。

历史快照只导入一次。先看会写进多少，再真正写入。同一个 `handle + 数据时间` 或同一个 `post_id + 数据时间` 会跳过。再跑一次不会多出行。缺回复字段的帖记成 `legacy`，不计入发帖数。来源是「历史导入」，数据时间用快照原来的 `as_of`。封禁沿用第②步：同一号连续两次封禁信号标成已封禁。不在名单里的号不会被自动加进去，包括已经封禁的号。

```bash
node cli.mjs ingest-legacy --dry-run 快照.json 短剧周数据.xlsx 短剧周数据.csv
node cli.mjs ingest-legacy 快照.json 短剧周数据.xlsx 短剧周数据.csv
```

这些真实快照不要提交进仓库。

## 测试

```bash
cd x-matrix-monitor
node --test tests/*.test.mjs
```

在仓库根目录执行 `npm test` 时，也会带上这里的测试。

## 目录

```
x-matrix-monitor/
  server.mjs          页面和只读接口
  cli.mjs             ensure-server / stop
  config.example.json
  lib/                建表、密钥、隧道、从麦田复制的纯函数
  src/access.mjs      Cloudflare Access 的校验函数，原样复制，这一步不启用
  web/                mt.css、mt.js、空页面
  tests/
```

后面的步骤不在这次：备用 CLI。自动选档已经会补拉当天漏掉的矩阵档，外部工具仍要按计划文件去读公开数据。

## 复制了哪些麦田组件

| 来源 | 放到 | 怎么用 |
|---|---|---|
| `src/web/mt.css` | `web/mt.css` | 整份，不改 |
| `src/web/mt.js` | `web/mt.js` | 格式化、顶栏、提示、图表。导航和灯按本项目改过，Logo 只留 X |
| `src/web/editorial.js` | `web/editorial.js` | 矩阵表和粉丝走势。列改成监控页要用的那些，没有环境切换 |
| `src/web/icon-180.png`、`icon-512.png`、`logos/x.svg` | `web/` | 原样 |
| `src/access.mjs` | `src/access.mjs` | 原样。服务没有调用它 |
| `src/web.mjs` | `server.mjs`、`lib/guard.mjs`、`lib/auth.mjs` | 本机 Host / 来源检查，以及 `?key=` 和 cookie |
| `src/tunnel.mjs` | `lib/tunnel.mjs`、`cli.mjs` | 快速隧道的参数、日志解析、写入数据目录。命名隧道的参数留着，没有接上 |
| `src/matrix/schedule.mjs` | `lib/schedule.mjs` | `shanghaiDay`、`shanghaiHour`、`dueSlot`、`runPaced`、`randomIntervalMs` |
| `src/matrix/review.mjs` | `lib/review.mjs` | 复盘纯函数。数据提醒里不再写登录页或浏览器窗口 |
| `src/matrix/editorial.mjs` | `lib/dates.mjs` | `shanghaiDate` |
| `src/matrix/matrix-view.mjs` | `lib/matrix-view.mjs` | `growthOverDays`、`matrixRows`。去掉了 profile 和后台字段 |
| `src/matrix/store.mjs` | `lib/db.mjs`、`lib/metrics.mjs` | 事务、补列、`validMetric`、`metricAliases`、只认 X 的 `identityOf` |
| `src/matrix/collector.mjs` | `lib/post-link.mjs` | `postKey`、`normalizeIdentity`，只认 X |
| `src/matrix/export.mjs` | `lib/csv.mjs` | `cell`、`line` |

`board.html` 在方案里标成可选，可以放到第二期，这一步没有复制大屏。没有复制飞书通知；网址变了由值守的人读 `public-url.txt` 再私下转发。

`web/mt.css` 按「整份不改」复制，文件末尾仍有一段麦田原来的环境控件样式。没有脚本去用它。
