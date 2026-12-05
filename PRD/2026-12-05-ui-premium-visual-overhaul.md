# PRD：全站视觉质感升级（字体 · 颜色 · 图标 · 卡片 · 动效）

- **日期**：2026-12-05
- **状态**：已实施完成（方案 C，**默认白天浅色主题**，顶栏支持一键切换星辰深色并记住选择）
- **范围**：`web/` 下全部页面（大屏 / 运营 / 矩阵 / 复盘 / 日历 / 账号 / 系统 / 团队各页）
- **不改**：数据口径、业务逻辑、信息内容本身（用户已确认内容 OK，只改"怎么呈现"）
- **参考对象**：T3 Code 星辰版「用量」面板（限额 / 令牌 / 费用三页）

---

## 0. 一句话需求（可直接复制给实施 Agent）

> 把 X 矩阵监控的前端升级成「Vercel / Linear / T3 Code 星辰版」那种克制、有质感的数据面板：建立一套**设计令牌**（颜色、字号、间距、圆角、阴影、动效），数字改用 Geist 字体 + 等宽数字，中文继续用苹方；**全站移除 emoji，统一换成 Lucide 线性图标**；收敛颜色——只保留一个品牌强调色，红绿黄只用于真正的状态；卡片改为左对齐、"标题行 + 大数字 + 底部数据对"的结构，删掉彩色顶边条；所有灰色解释性小字只能放在标题同行、卡片底栏或 ⓘ 提示里；卡片悬停时 180ms 轻微放大上浮 + 跟随鼠标的 3D 倾斜和光斑；同时支持浅色/深色两套主题，大屏模式默认深色。

---

## 1. 问题诊断：把"感觉粗糙"翻译成专业名词

用户的直觉是对的。对照截图，"劣质感"来自下面 9 个具体问题：

| # | 你的感受（口语） | 专业说法 | 截图里的具体表现 |
|---|---|---|---|
| 1 | 一眼看上去很乱，不知道先看哪 | [视觉层级（Visual Hierarchy）](https://vibe-hub.org/visual-hierarchy) 弱 | 卡片里名字、标签、状态、数字、小字全都差不多抢眼；粉丝 **1,398** 30天 **13**帖 这类行里每个数字都加粗 |
| 2 | 字体普通、不高级 | [排版（Typography）](https://vibe-hub.org/typography) 缺少字号阶梯 | 现在有 11.5 / 12 / 12.5 / 13 / 13.5 / 14 / 14.5 / 15 共 8 种相近字号，彼此差 0.5px，看不出节奏，只显得"随手写" |
| 3 | 颜色搭配廉价、花 | 色彩没有收敛（缺少**中性色主导 + 单一强调色**）| 蓝链接、红胶囊、橙标签、绿标签、紫柱子、粉热力格同时出现；"搜索不可见"在一屏里重复 15 次红色 |
| 4 | 标签太多像糖果 | [徽标（Badge）](https://vibe-hub.org/badge) 泛滥 | 一张小卡同时有分组胶囊 + 状态胶囊 + 涨跌胶囊，三种底色 |
| 5 | 卡片上面那条彩色边很土 | 过时的"彩色顶边条"后台模板样式 | 大屏 / 复盘 / 团队的 4 张 KPI 卡顶部蓝/紫/橙/绿 3px 边，被圆角弯成"微笑弧" |
| 6 | 图标 low | 用 emoji 代替 [图标（Icon）](https://vibe-hub.org/icon) | 运营页 🔴🟢🟡🤖🔥⚠️✍️：emoji 每个系统渲染不同、自带饱和色、无法统一线宽和颜色 |
| 7 | 灰色解释字放在旁边很乱 | 违反**格式塔接近原则**：说明文字离它解释的对象太远 | 运营卡片右上角"命中「搜索不可见」，进入红牌排查…"漂在离账号名 600px 外的地方；同一句话重复 5 遍 |
| 8 | 没有呼吸感 | [间距（Space）](https://vibe-hub.org/space) 没有统一规则 | 区块间距、卡片内边距、行间距各不相同；居中对齐导致每张卡左边缘都不齐 |
| 9 | 鼠标移上去没感觉 | 缺少[悬停（Hover）](https://vibe-hub.org/hover)[微交互（Micro-interaction）](https://vibe-hub.org/micro-interaction) | CSS 里其实写了 `--rx/--ry` 3D 倾斜变量，但 JS 从未赋值，效果不存在 |

另外两个工程层面的根因：

- **颜色硬编码在 JS 里**：`#4f46e5` 在 `editorial.js / team.js / app.js` 出现 10+ 处，图表没法统一换色、也做不了深色模式 → 必须改成 [设计令牌（Design Token）](https://vibe-hub.org/design-token)。
- **字体依赖 Google Fonts CDN**：本机工具在国内网络下经常加载失败，回退到系统字体后数字宽窄不一 → 改为本地自托管。

---

## 2. T3 Code 星辰版为什么"有质感"——拆解

| 手法 | T3 的做法 | 我们要学的点 |
|---|---|---|
| ① 中性色主导 | 画面 90% 是黑/灰，只有数据本身用一种颜色（令牌页全橙、费用页全橙+绿） | 每页只允许 **1 个数据强调色**；红/绿/黄只给状态 |
| ② 超大数字 + 行内小单位 | `64%` 巨大加粗，旁边 `本周剩余` 小灰字**基线对齐**跟在后面 | 大数字和它的说明放同一行，不再上下分两行居中 |
| ③ 一律左对齐 | 所有卡片左边缘在一条线上 | 取消 KPI 卡居中对齐 |
| ④ 发丝线分隔 + 底栏 | 卡片底部一条 1px 分隔线，下面是"重置时间 + 刷新图标按钮" | 卡片底部文字改成结构化**底栏**，而不是一行普通灰字 |
| ⑤ 图标装进小方块 | Grok / Cursor / Antigravity 图标放在 24px 圆角方块里 | Lucide 图标 + 浅色底方块，成为每张卡的"身份标识" |
| ⑥ 说明文字紧跟标题 | "这周的重置　圆点是重置时刻；斜纹是…" 同一行，标题粗、说明细 | 解释文字只能紧跟标题或进提示框 |
| ⑦ 序号用等宽数字 | 表格 `01 02 03`、数字列右对齐 | 全站数字 `tabular-nums`，序号补零 |
| ⑧ 克制的胶囊 | 只有关键率值（`94.9%`）用绿色胶囊 | 胶囊只用于"需要被注意的数字" |
| ⑨ 快速悬停反馈 | 悬停卡片 ~150ms 轻微放大，立即回弹 | 见第 7 章动效规范 |

---

## 3. 整体风格方案（三选一）

| 方案 | 描述 | 优点 | 代价 |
|---|---|---|---|
| A. 精修浅色 | 保持浅色，参考 Vercel / Linear 浅色版重做组件 | 改动最小、日间办公舒适 | 质感上限低于深色；与你喜欢的 T3 星辰风不一致 |
| B. 星辰深色 | 全站改深色，直接对标 T3 截图 | 质感最强，大屏投屏效果好 | 白天长时间看表格偏累；所有截图/复制出去的图都是黑底 |
| **C. 双主题令牌化（已选定）** | 一套组件 + 浅/深两套令牌；**默认白天浅色**，顶栏提供一键切换「星辰深色 / 白天浅色」按钮并写入 localStorage 记住偏好 | 日间阅读清透舒适，夜间/投屏可秒切星辰深色；令牌化后以后改色只改一处 | 需要浅色、深色两轮视觉验收 |

**推荐 C**：因为第 1 章的根因本来就要求把颜色抽成令牌，令牌一建好，深色主题只是"再填一套值"，边际成本很低，却能直接拿到 T3 那种星辰质感。

---

## 4. 设计令牌（Design Tokens）

> 实施方式：全部写在 `web/mt.css` 顶部 `:root` 与 `[data-theme="dark"]`。**JS 里不允许再出现任何 `#xxxxxx` 颜色**，SVG 图表一律用 `fill="var(--c1)"` / `stroke="var(--accent)"`。

### 4.1 颜色

```css
:root{ /* 浅色 */
  --bg:#F4F5F7;           /* 页面底 */
  --surface-1:#FFFFFF;    /* 卡片 */
  --surface-2:#F9FAFB;    /* 卡片内凹区 / 表格悬停 */
  --surface-3:#F0F1F4;    /* 胶囊底 / 分段器底 / 图标方块底 */
  --border-1:rgba(17,24,39,.06);
  --border-2:rgba(17,24,39,.11);

  --text-1:#0A0D14;       /* 标题、主数字 */
  --text-2:#525866;       /* 正文、标签 */
  --text-3:#868C98;       /* 次要说明（对比度 ≥ 4.5:1 才可用于正文） */
  --text-4:#B8BCC6;       /* 占位、禁用、坐标轴 */

  --accent:#3E63DD;  --accent-soft:#EDF2FE;  --accent-text:#3A5BC7;  /* 唯一品牌强调色 */
  --success:#2B9A66; --success-soft:#E6F6EB; --success-text:#218358;
  --warning:#E5930A; --warning-soft:#FFF4E0; --warning-text:#AD5700;
  --danger:#E5484D;  --danger-soft:#FEEBEC;  --danger-text:#CE2C31;

  /* 图表分类色（同明度一组，只在"需要区分多个系列"时使用） */
  --c1:#3E63DD; --c2:#12A594; --c3:#F76B15; --c4:#8E4EC6;
  --c5:#E54666; --c6:#0090FF; --c7:#46A758; --c8:#FFB224;
  --c-muted:#C9CDD5;
}
[data-theme="dark"]{ /* 星辰深色 */
  --bg:#09090B;
  --surface-1:#131316;
  --surface-2:#1A1A1F;
  --surface-3:#232329;
  --border-1:rgba(255,255,255,.06);
  --border-2:rgba(255,255,255,.11);

  --text-1:#F5F5F6; --text-2:#A0A4AE; --text-3:#6E7380; --text-4:#484C55;

  --accent:#7B93FF;  --accent-soft:rgba(123,147,255,.14); --accent-text:#9EB1FF;
  --success:#3DD68C; --success-soft:rgba(61,214,140,.12); --success-text:#3DD68C;
  --warning:#FFA057; --warning-soft:rgba(255,160,87,.12); --warning-text:#FFA057;
  --danger:#FF6369;  --danger-soft:rgba(255,99,105,.12);  --danger-text:#FF6369;
  --c-muted:#3A3D45;
}
```

**用色铁律**

1. 一屏中，彩色面积不超过 10%；其余全部是 `surface / text / border`。
2. 单系列图表（浏览趋势、令牌柱状图等）**只用 `--accent`**，不再用默认紫 `#4f46e5`。
3. 账号小卡的迷你走势线默认用 `--text-4` 中性灰，**只有异常账号才变红**，悬停时变 `--accent`——颜色要"有意义"才出现。
4. 红色只表示"需要你现在处理"。同一类异常在同一屏出现 ≥3 次时，改用"状态点 + 文字"而不是红底胶囊（避免**告警疲劳**）。
5. 链接不再默认蓝色：表格里的账号名用 `--text-1`，悬停出现下划线 + 箭头图标。

### 4.2 字体

| 用途 | 字体 | 说明 |
|---|---|---|
| 数字、英文、大数字 | **Geist**（Vercel 出品，SIL OFL 开源） | 几何感强、数字精致，与 T3 截图里的大数字气质一致 |
| 时间、ID、序号、代码 | **Geist Mono** | 发帖清单时间 `00:41`、表格序号 `01`、账号 ID |
| 中文 | 系统 **苹方 PingFang SC**（Mac） → HarmonyOS Sans SC → MiSans → Microsoft YaHei | 中文 Web 字体动辄数 MB，不加载，直接用系统最佳字体 |

```css
--font-sans:"Geist","PingFang SC","HarmonyOS Sans SC","MiSans","Microsoft YaHei",system-ui,sans-serif;
--font-num:"Geist","PingFang SC",system-ui,sans-serif;
--font-mono:"Geist Mono",ui-monospace,"SF Mono",Menlo,monospace;
```

- 字体文件：下载 Geist / Geist Mono 的 **Variable woff2**，放入 `web/fonts/`，用 `@font-face` 本地加载（`font-display:swap`）；**删除 `index.html` 里的 Google Fonts 链接**。
- 全局 `font-variant-numeric: tabular-nums`（等宽数字，数字上下对齐不跳动）。
- **负字距只用于数字/英文**（`.num` 类），中文永远 `letter-spacing:0`——中文加负字距会挤成一团，这是现在大标题显得局促的原因之一。
- 中文最大字重用 600（Semibold），不用 700；小于 13px 的中文不加粗。

### 4.3 字号阶梯（全站只允许这 8 档）

| 令牌 | 字号 / 行高 | 字重 | 字距 | 用于 |
|---|---|---|---|---|
| `--fs-hero` | 44 / 1.0 | 600 | -0.04em | KPI 大数字、顶栏时钟 |
| `--fs-num` | 30 / 1.05 | 600 | -0.035em | 账号小卡主数字 |
| `--fs-h2` | 18 / 1.35 | 600 | 0 | 区块标题（"近 7 天浏览趋势"） |
| `--fs-h3` | 15 / 1.4 | 600 | 0 | 卡片标题、账号名 |
| `--fs-body` | 14 / 1.6 | 400 | 0 | 正文、表格内容 |
| `--fs-meta` | 12.5 / 1.45 | 500 | 0 | 标签、底栏、说明 |
| `--fs-micro` | 11.5 / 1.3 | 500 | 0.02em | 坐标轴、徽标、表头 |
| `--fs-mono` | 13 / 1.4 | 500 | 0 | 时间、序号（Geist Mono） |

**单位缩小规则**：`45.2万`、`99.1%`、`$66` 这类数字，单位/符号用 `0.55em`、`--text-2`、字重 500、左距 2px：

```html
<span class="num">45.2<span class="u">万</span></span>
```

### 4.4 间距（4 的倍数网格）

```
--sp-1:4px  --sp-2:8px  --sp-3:12px  --sp-4:16px  --sp-5:20px
--sp-6:24px --sp-8:32px --sp-10:40px --sp-14:56px
```

| 场景 | 值 |
|---|---|
| 卡片内边距 | 20px（小卡）/ 24px（大面板） |
| 卡片之间网格间隙 | 16px |
| 区块标题 → 内容 | 12px |
| 区块 → 下一个区块 | 40px（现在约 26px，**呼吸感主要靠加大这里**） |
| 卡片内：标题行 → 大数字 | 12px；大数字 → 走势 | 16px；底栏上方分隔线上下各 12px |
| 页面左右边距 | ≥ 1440 屏 32px，常规 24px，移动端 16px |
| 内容最大宽度 | 1600px 居中 |

### 4.5 圆角（同心圆角规则：内圆角 = 外圆角 − 内边距）

`--r-card:18px` · `--r-inner:12px`（卡内区块）· `--r-control:10px`（按钮、输入框）· `--r-icon:8px`（图标方块）· `--r-pill:999px`

### 4.6 阴影 / 层级

```css
:root{
  --e1:0 0 0 1px var(--border-1),0 1px 2px rgba(16,24,40,.04);                                   /* 静止卡片 */
  --e2:0 0 0 1px var(--border-1),0 4px 12px -2px rgba(16,24,40,.06),0 2px 4px -2px rgba(16,24,40,.04); /* 浮层 */
  --e3:0 0 0 1px var(--border-2),0 18px 36px -10px rgba(16,24,40,.14),0 4px 8px -4px rgba(16,24,40,.06); /* 悬停 */
}
[data-theme="dark"]{
  --e1:0 0 0 1px var(--border-1),inset 0 1px 0 rgba(255,255,255,.035);
  --e2:0 0 0 1px var(--border-1),0 8px 24px -8px rgba(0,0,0,.5);
  --e3:0 0 0 1px var(--border-2),0 22px 44px -12px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.06);
}
```

深色下靠"1px 亮边 + 顶部内高光"区分层级，而不是靠阴影——这正是 T3 卡片看起来"像玻璃板"的原因。

### 4.7 动效令牌

```
--ease-out:cubic-bezier(.2,.8,.2,1);     --ease-spring:cubic-bezier(.34,1.56,.64,1);
--dur-1:120ms（按下、颜色） --dur-2:180ms（悬停） --dur-3:280ms（展开） --dur-4:450ms（倾斜复位）
```

---

## 5. 图标：彻底告别 emoji

### 5.1 选型

| 图标库 | 协议 | 风格 | 结论 |
|---|---|---|---|
| **Lucide**（lucide.dev） | ISC | 线性、24 网格、1500+ 图标；shadcn/ui 与 T3 Code 同款风格 | **推荐主力** |
| Phosphor（phosphoricons.com） | MIT | 6 种字重含双色调 | 备选：需要"双色填充"风格时 |
| Tabler Icons（tabler.io/icons） | MIT | 5000+ 线性 | 备选：Lucide 缺图时补位 |
| Iconify / Icones（icones.js.org） | — | 聚合搜索 20 万图标 | 找图工具，不作为依赖 |

### 5.2 接入方式（项目是无构建的原生 JS，保持零依赖）

- 新建 `web/icons.js`：从 Lucide 复制本项目用到的约 30 个图标的 SVG path（文件头保留 ISC 许可声明），导出 `icon(name, {size=16, stroke=1.75})` 返回内联 `<svg>` 字符串。
- 图标颜色一律 `stroke="currentColor"`，由父元素文字颜色控制。
- 尺寸规范：行内 14px、标题前 16px、图标方块内 16px（方块 28×28，`--surface-3` 底，`--r-icon`）、空状态 32px。
- 线宽统一 1.75。

### 5.3 emoji → 图标映射表（运营页全部替换）

| 现在 | 位置 | 替换为 Lucide | 颜色 |
|---|---|---|---|
| 🔴 优先处理 | 区块标题 | `siren` | `--danger` 方块底 `--danger-soft` |
| 🔴 待救火 N | 顶部汇总 | `flame` | `--danger` |
| 🟢 暂无红牌 | 顶部汇总 | `shield-check` | `--success` |
| 🟢 今日发帖 | 顶部汇总 / 区块标题 | `send` | `--accent` |
| 🟡 养号打卡 | 顶部汇总 / 区块标题 | `sprout` | `--warning` |
| 🤖 明日运营建议 | AI 卡片标题 | `sparkles` | `--accent` |
| 🔥 爆帖 | 爆帖提示 | `trending-up` | `--warning` |
| ⚠️ 撞车提示 | 警示条 | `triangle-alert` | `--warning` |
| 🤖 自动捕获 | 日志标签 | `bot` | `--text-3` |
| ✍️ 人工 | 日志标签 | `pen-line` | `--text-3` |
| 建议增加 / 减少 / 重点观察 | AI 三栏 | `circle-plus` / `circle-minus` / `eye` | success / danger / accent |
| `?` 帮助圆点 | 表头 | `circle-help` 13px | `--text-4`，悬停 `--text-2` |
| `!` 状态圆点 | 搜索不可见 | `eye-off` 13px | `--danger-text` |
| `✓` 正常 | 状态 | 6px 实心圆点 | `--success` |
| 短剧 / 真人 分组 | 卡片/表格 | `clapperboard` / `user-round` 12px + 文字 | `--text-3` |
| 刷新数据 / 复制 / 设置 | 按钮 | `refresh-cw` / `copy` / `settings-2` | 跟随按钮 |
| 查看单号 → | 卡片底 | `arrow-up-right`（悬停才出现） | `--text-3` → `--accent` |
| 🧪 / 🛠 / ⚖ / 💀 | ops.js 其余文案 | `flask-conical` / `wrench` / `scale` / `ban` | `--text-3` 或对应语义色 |
| ✓ / ✕（文本字符） | app / ops / team / editorial / mt.js | `check` / `x` 图标 | 跟随上下文 |
| ★ | editorial.js 热力图最热格 | `star` 10px，或改为 1px 描边高亮（见 8.4） | `--text-1` |
| 🥇🥈🥉 | editorial.js 排行榜 | Geist Mono 序号 `01 02 03`（见 8.3） | 前三 `--text-1` |

> 现状盘点（2026-12-05）：`web/*.js` 共 54 处 emoji / 符号字符（分布在 47 行），其中 ops.js 24 处、app.js 10 处、team.js 9 处、editorial.js 8 处、mt.js 3 处。

**验收**：`perl -CSD -ne 'print "$ARGV:$.\n" if /[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]/; close ARGV if eof' web/*.js` 结果为 0。

---

## 6. 组件规范

### 6.1 KPI 指标卡（大屏 / 复盘 / 团队顶部 4 张卡）

**现在**：居中对齐 + 彩色顶边条 + 标签在上、数字居中、胶囊挤在下面。

**改为**（左对齐，T3 结构）：

```
┌──────────────────────────────────────┐
│ [▢图标] 近 7 天浏览            ↑ 87.8x │ ← 标题行：28px 图标方块 + fs-meta 标签(text-2)；右侧涨跌胶囊
│                                      │
│ 455,796                              │ ← fs-hero 44px Geist 600
│                                      │
│ ──────────────────────────────────── │ ← 1px border-1 发丝线
│ 互动 2.3%   藏 6.35‰   深互 33.7%      │ ← 底栏：数据对（见 6.3）
└──────────────────────────────────────┘
```

- **删除** `.tile.accent-*` 彩色顶边条。
- 4 张卡的身份区分靠**图标**而不是颜色：总粉丝 `users`、发帖 `file-text`、浏览 `eye`、曝光 KPI `target`。
- 涨跌胶囊：`↑` 用 `--success-soft/--success-text`，`↓` 用 `--danger-soft/--danger-text`，字号 `--fs-micro`，高度 20px，前置 `arrow-up-right / arrow-down-right` 12px 图标。
- KPI 进度条：高 4px、圆角满、底色 `--surface-3`，填充 `--accent`；达标后填充 `--success`，并在右端显示 `达标 141%` 文字，不再用两个胶囊。
- "调整"按钮改成右上角 `pencil` 图标按钮（悬停出现）。

### 6.2 账号小卡（大屏"账号 30 天每日曝光走势"）——**本次重点**

用户最在意的"卡片上下各一行普通字"，解决思路：**上面那行变成"身份栏"，下面那行变成"数据底栏"**，把平铺的文字变成有结构的信息。

**现在**：
```
越界短剧 [短剧] [✓正常]
451,692
粉丝 1,398  30天 13帖  互动 2.3%        ← 一行普通字，每个数字都加粗
～～～～～～走势线～～～～～～
近 7 天 45万 · 13帖        查看单号 →   ← 一行普通字
```

**改为**：
```
┌──────────────────────────────────────┐
│ [越] 越界短剧                  ● 正常 │ ← 身份栏
│      ⌖ 短剧                           │
│                                      │
│ 451,692  30 天曝光                    │ ← 主数字 30px + 行内单位说明（基线对齐）
│                                      │
│ ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▂▇▅▃▁               │ ← 面积走势：1.5px 线 + 渐变填充
│ ──────────────────────────────────── │
│ 粉丝      发帖      互动率    近 7 天   │ ← 数据底栏：4 列数据对
│ 1,398     13        2.3%     45.2万   │
└──────────────────────────────────────┘
         悬停时右上角浮现 ↗ 图标，整卡可点击进入单号页
```

- **身份栏**：左侧 32px 圆角方块头像（无头像时用账号名首字，`--surface-3` 底 + `--text-2` 字；有 X 头像则显示头像）；账号名 `--fs-h3`；名下第二行 `--fs-micro` `--text-3` 显示分组图标+文字，**不再用彩色胶囊**。
- **状态**：右上角"6px 圆点 + `--fs-meta` 文字"。正常 = 绿点 + `--text-3` 文字；异常 = 红点 + `--danger-text` 文字 `搜索不可见`；**不加底色**。
- **主数字行**：数字 `--fs-num`，后面紧跟 `30 天曝光`（`--fs-meta`、`--text-3`、左距 8px、基线对齐）。没发帖时显示 `—` + `暂无发帖`，不要用 30px 大字写中文"暂无发帖"。
- **走势线**：默认 `--text-4`；异常账号 `--danger`；悬停整卡时过渡为 `--accent`（200ms）。线下面积填充 `--accent` 12% → 0% 竖向渐变。末端保留一个 4px 圆点。
- **数据底栏（数据对）**：4 列等宽网格；上行标签 `--fs-micro` `--text-3`；下行数值 `--fs-h3`-ish 14px 600 `--text-1` Geist。涨跌幅只在"近 7 天"那一列，以小号彩色文字 `↓67%` 跟在数值后，**不用胶囊**。
- **删除** "查看单号 →" 文字链接：整卡可点击，悬停右上角出现 `arrow-up-right` 图标（与状态互换位置或叠在状态左侧）。

### 6.3 数据对（Stat Pair）——替代所有"灰字 · 拼接 · 长串"

凡是 `粉丝 9 · 30天 22帖 · 互动 1%`、`浏览 13,055 · 赞 419 · 转 64` 这种用 `·` 串起来的灰色长句，统一改成：

```
标签(fs-micro, text-3)
数值(14px/600, text-1, Geist)
```

横向排列、列间距 24px。空间不够时（表格单元格内）退化为一行：`浏览 13,055` 中标签 `--text-3`、数值 `--text-1` 500，**数值不加粗到 700**，分隔用 12px 间距代替 `·`。

### 6.4 徽标 / 状态 / 胶囊 —— 三级强度

| 级别 | 样式 | 用于 | 数量限制 |
|---|---|---|---|
| L1 状态点 | 6px 圆点 + 文字，无底色 | 正常 / 异常 / 养号中 等状态 | 不限 |
| L2 中性徽标 | `--surface-3` 底、`--text-2` 字、高 20px、圆角满 | 分组、阶段（L3 主力、养号 D2） | 每卡 ≤1 |
| L3 语义胶囊 | `--xxx-soft` 底 + `--xxx-text` 字 | 涨跌幅、健康分低、需要行动的项 | 每卡 ≤1，每屏同类 ≤3 |

- 现在"异常雷达"里 5 行都是红底胶囊 `搜索不可见` → 改为 L1：`eye-off` 图标 + 红色文字，行尾一个 `chevron-right`。
- 矩阵表"健康/阶段"列 `黄牌 40分` → 改为 `40` 数字 + 一个 24px 迷你环形进度（颜色按分数段），右侧 `--text-3` 文字 `黄牌`。

### 6.5 区块标题（Section Header）

```
近 7 天浏览趋势  按日汇总 · 柱上数字为发帖数               [+] [−]
└ fs-h2 text-1 ┘└ fs-meta text-3，左距 10px，基线对齐 ┘     └ 右侧只放操作按钮 ┘
```

- 右侧**只允许放操作**（按钮、分段器、"展开"），不再放解释文字。
- 现在右侧的说明（"点击看单帖""无异常时本区自动隐身""按本周期浏览量降序"）移到标题后面紧跟，或改成标题后的 `info` 13px 图标 + [文字提示（Tooltip）](https://vibe-hub.org/tooltip)。

### 6.6 解释性灰字的"三处原则"（解决"一眼看上去很乱"）

1. 解释文字只能出现在 3 个位置：**标题同行紧跟**、**卡片底栏**、**ⓘ 提示框**。
2. 超过 20 个字的解释一律进提示框（悬停 / 键盘聚焦弹出，深色浮层 `--surface-1` + `--e2` + 12px 圆角 + 最大宽 280px）。
3. 同一句解释在一屏只出现一次（运营页 5 张卡重复 5 遍的"命中「搜索不可见」…"见 8.2 合并方案）。
4. `--text-3` 文字的最小字号 12px，对比度 ≥ 4.5:1（WCAG AA）。

### 6.7 分段控制器（顶部导航 / 今天·近7天 / 个人·团队 / 日报·周报）

- 容器：`--surface-3` 底、高 32px、内边距 3px、圆角满。
- 选中项：一个**会滑动的白色滑块**（深色下 `--surface-1`）+ `--e1`，切换时滑块平移 220ms `--ease-out`，而不是瞬间换底色——这是 T3 顶部"费用/令牌/限额"切换有质感的原因。
- 文字 `--fs-meta` 500，未选中 `--text-2`，选中 `--text-1` 600。
- 现在"近 7 天"选中用纯黑实心胶囊，太重 → 统一为滑块样式。

### 6.8 按钮

| 类型 | 样式 |
|---|---|
| 主按钮（重新统计、立即采集） | 高 32px、`--accent` 底、白字、`--r-control`、前置图标；悬停亮度 +6%；按下 `scale(.97)` |
| 次按钮（复制复盘、刷新数据） | `--surface-1` 底 + `--border-2` 1px 描边 + `--text-1` 字 |
| 图标按钮（刷新、编辑、展开） | 28×28 圆形，`--text-3`，悬停 `--surface-3` 底 + `--text-1` |

全部按钮需要 `:focus-visible` 2px `--accent` 外环（偏移 2px）。

### 6.9 表格（矩阵 / 复盘 / 团队明细）

- 行高 48px；表头 `--fs-micro` 500 `--text-3`，**不加粗**，底部 1px `--border-2`；表头吸顶。
- 账号名列：`--text-1` 500，左侧 22px 头像方块；悬停行时名字出现下划线 + `arrow-up-right`。
- 数字列右对齐、Geist、等宽；"合计"行用 `--surface-2` 底 + 600 字重。
- 序号列用 Geist Mono 补零 `01 02 03`（参考 T3 模型明细表）。
- 行悬停：`--surface-2` 底，120ms。
- 空值统一 `—`（em dash，`--text-4`）。
- 表头 `?` → `circle-help` 图标 + 提示框。

### 6.10 空状态

团队页"当前窗口暂无发帖与曝光记录"：32px `chart-no-axes-column` 图标（`--text-4`）+ `--fs-body` `--text-2` 主句 + `--fs-meta` `--text-3` 副句 + 可选次按钮"切换到上周"。垂直居中，整体上移 10%（视觉居中）。

---

## 7. 动效规范：Hero 悬停 + 3D 倾斜 + 光斑

### 7.1 三层效果（只用于 KPI 卡、账号小卡、AI 建议子卡；表格和长面板不用）

| 层 | 触发 | 参数 |
|---|---|---|
| ① 快速放大上浮（Hero） | `:hover` | `transform: translateY(-2px) scale(1.015)`；阴影 `--e1 → --e3`；时长 `--dur-2` 180ms，`--ease-out` |
| ② 3D 倾斜（Tilt） | 鼠标在卡片内移动 | 最大 ±4°，`perspective(900px)`；离开时 450ms 复位 |
| ③ 光斑（Spotlight） | 鼠标在卡片内移动 | 卡片内一个跟随鼠标的径向渐变光：浅色 `rgba(62,99,221,.06)`，深色 `rgba(255,255,255,.06)`，半径 260px；同时 1px 边框在鼠标附近变亮 |
| ④ 按下 | `:active` | `scale(.985)`，`--dur-1` 120ms |

### 7.2 实现草图（约 25 行，给实施 Agent 参考；复用 `mt.css` 里已有的 `--rx/--ry`）

```js
// web/fx.js —— 只给带 .fx-card 的元素加效果
const canHover = matchMedia('(hover:hover) and (pointer:fine)').matches;
const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
if (canHover && !reduce) {
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest('.fx-card'); if (!card) return;
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    requestAnimationFrame(() => {
      card.style.setProperty('--ry', `${(x - .5) * 8}deg`);   // ±4°
      card.style.setProperty('--rx', `${(.5 - y) * 8}deg`);
      card.style.setProperty('--mx', `${x * 100}%`);
      card.style.setProperty('--my', `${y * 100}%`);
    });
  }, { passive: true });
  document.addEventListener('pointerout', (e) => {
    const card = e.target.closest('.fx-card');
    if (card && !card.contains(e.relatedTarget)) { card.style.setProperty('--rx','0deg'); card.style.setProperty('--ry','0deg'); }
  });
}
```

```css
.fx-card{transform:perspective(900px) rotateX(var(--rx,0)) rotateY(var(--ry,0)) translateY(var(--ty,0)) scale(var(--s,1));
  transition:transform var(--dur-4) var(--ease-out),box-shadow var(--dur-2) var(--ease-out);will-change:transform}
.fx-card:hover{--ty:-2px;--s:1.015;box-shadow:var(--e3);transition:transform var(--dur-2) var(--ease-out),box-shadow var(--dur-2)}
.fx-card:active{--s:.985;transition-duration:var(--dur-1)}
.fx-card::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;opacity:0;
  background:radial-gradient(260px circle at var(--mx,50%) var(--my,50%),var(--spot),transparent 70%);transition:opacity var(--dur-2)}
.fx-card:hover::after{opacity:1}
:root{--spot:rgba(62,99,221,.06)} [data-theme="dark"]{--spot:rgba(255,255,255,.06)}
```

### 7.3 其他微交互

- **数字滚动**：页面首次加载或切换周期时，KPI 大数字 600ms 从旧值滚动到新值（`requestAnimationFrame` + easeOut），只滚动一次。
- **分段器滑块**：见 6.7。
- **图表悬停**：柱状图悬停某根柱子时，其余柱子透明度降到 35%（160ms）。
- **入场**：卡片首次渲染从 `opacity:0; translateY(6px)` 到正常，按网格顺序每张延迟 30ms，总时长 ≤ 400ms。
- **全部动效**在 `prefers-reduced-motion:reduce` 与触屏设备（`hover:none`）下关闭倾斜和光斑，仅保留颜色过渡。

---

## 8. 页面级改造清单

### 8.1 顶栏（全站）

- Logo：28px 黑色圆角方块（深色下白色）内放 X 标志 + `矩阵数据监控` `--fs-h3` 600；去掉现在 21px 粗体大标题的"标题党"感。
- 主导航、个人/团队：改为 6.7 滑块分段器。
- 三个状态灯（守护服务 / 更新 10:08 / 账号健康 3/8）：合并为一个"系统状态"胶囊：`● 运行中 · 10:08 更新 · 3/8 健康`，点击弹出详情浮层；有异常时圆点变红。顶栏噪音减少 2/3。
- 时钟：Geist 26px 500 等宽，日期 `--fs-meta` `--text-3` 放在时钟上方小字（而不是左侧）。
- 新增主题切换图标按钮（`sun` / `moon`）。

### 8.2 运营页（`#/ops`）——问题最集中

1. **顶部汇总卡**：三个 emoji 胶囊 → 三个"图标方块 + 数据对"（`flame 待救火 5`、`send 今日发帖 0/7`、`sprout 养号打卡 0/2`），左对齐横排；下方那行免责声明灰字 → 收进标题旁 `info` 图标提示框。
2. **优先处理卡片**：
   - 去掉 4px 红色左边框；改为中性卡片，左侧 3px 圆角竖条（高度 60%、`--danger` 颜色）作为克制的严重度标识。
   - 第 1 行：复选框 + 账号名 + 健康分迷你环（`30`）+ L2 中性徽标 `低资产`。
   - 第 2 行：建议正文 `--fs-body` `--text-2`。
   - 右上角漂浮的"命中「搜索不可见」…" → 改为第 1 行末尾的 L1 原因标签 `eye-off 搜索不可见`，完整说明进提示框。
   - "查看 3 步恢复剧本…（2 条）+" → 带 `chevron-down` 的折叠按钮，展开动画 280ms。
   - **合并重复**：≥2 个账号的诊断与建议完全相同时，合并成一张组卡：标题 `4 个号 · 低资产 · 建议评估止损换号`，下面一排账号头像小芯片（可单独勾选）。内容不丢，屏幕长度缩短约 60%。
3. **明日运营建议**：`🤖` → `sparkles` 图标方块；"更新于 / 基于…"两个蓝色胶囊 → 一行 `--fs-meta` `--text-3` 文字跟在标题后；三栏子卡用 `--surface-2` 底、无边框，栏标题配 `circle-plus / circle-minus / eye` 图标；列表圆点用 4px `--text-4` 自定义圆点；行长不超过 36 个汉字。
4. **今日发帖清单**：时间 `Geist Mono` 15px 600，时间窗 `--fs-mono` `--text-3`；`黄牌 / 红牌纯绿` 改为 L1 状态点；右侧"单号热力邻域(+1h)"改为 `--fs-micro` L2 中性徽标；撞车警示条 `⚠️` → `triangle-alert`，底色 `--warning-soft`，圆角 12px。

### 8.3 大屏（`#/screen`）

- 4 张 KPI 卡按 6.1 重做。
- 浏览趋势柱状图：柱子 `--accent`、顶部 4px 圆角、宽度为分格 56%；柱顶 `8帖` 标签改为只在悬停提示框中显示（或只标注最大值那一根）；网格线最多 3 条、`--border-1`；坐标轴文字 `--fs-micro` `--text-4`。
- 异常雷达：L1 状态 + 行尾 `chevron-right`，行悬停 `--surface-2`；5 个号同一原因时，顶部加一句汇总"5 个号搜索不可见"。
- 曝光构成环形图：环宽 10px、端点圆角、段间 2px 空隙；越界短剧 99.1% 用 `--accent`，其余用 `--c-muted` 灰阶 + 悬停高亮；图例数值右对齐 Geist。
- 内容排行榜：序号改为 Geist Mono `01`，前三名序号用 `--text-1`，其余 `--text-4`（**去掉金银铜彩色圆圈**）；浏览量右对齐 `--text-1` 600，不用蓝色。
- 账号小卡按 6.2 重做。

### 8.4 矩阵（`#/matrix`）

- 表格按 6.9；健康列按 6.4 迷你环。
- 三个开关（显示账号 ID 等）：统一为 28×16 小号开关 + `--fs-meta` 标签，收进一个 `sliders-horizontal` "显示选项" 下拉，减少顶部横向杂乱。
- 热力图：改为**单色顺序色阶**（`--accent` 5 档透明度：8% / 20% / 38% / 60% / 90%），格子圆角 6px、间距 3px；最热格加 1px `--text-1` 描边而不是红色；格内只放倍率，帖数进提示框。现在的粉红色系让人误以为是"报警"。
- 净涨粉折线：2px 线、只在悬停与末端显示圆点；图例改成横向 L1 圆点 + 名称 + 数值，`--fs-meta`。

### 8.5 复盘（`#/traffic`）

- KPI 卡按 6.1；`-47,657` 这种裸数字加上标签 `较上一日`。
- "最高曝光帖"：标题 `--fs-body` `--text-1` 单行省略，下面指标行按 6.3 数据对的单行形态。

### 8.6 团队（总览 / 周报 / 排行）

- KPI 卡按 6.1；"新起量"灰胶囊 → L2 中性徽标，每卡只保留 1 个。
- 空图表按 6.10 空状态。
- 健康结构条：高度 6px、段间 2px 空隙、圆角满。

---

## 9. 资源清单：去哪里找高质量素材

> 本项目是**无构建原生 JS**，React 组件库不能直接装，但可以作为"样式参考 + 移植来源"。

| 类别 | 资源 | 用途 | 协议 |
|---|---|---|---|
| 字体 | **Geist / Geist Mono**（vercel.com/font） | 主数字字体 | OFL |
| 字体 | Inter（rsms.me/inter） | 备选 | OFL |
| 字体 | MiSans（hyperos.mi.com/font）、HarmonyOS Sans | Windows/非 Mac 中文回退 | 免费商用（以官网条款为准） |
| 图标 | **Lucide**（lucide.dev） | 主力图标 | ISC |
| 图标 | Phosphor、Tabler、Icones 聚合搜索 | 补位 / 找图 | MIT |
| 配色 | **Radix Colors**（radix-ui.com/colors） | 本 PRD 的颜色即取自 Radix 的 slate/indigo/grass/amber/red 阶梯，可直接查更多色阶 | MIT |
| 配色 | Adobe Leonardo、Realtime Colors | 校验对比度、预览配色 | — |
| 组件参考 | **shadcn/ui** + shadcn Charts（ui.shadcn.com） | 卡片、表格、图表的间距与层级参考 | MIT |
| 组件参考 | **Tremor**（tremor.so） | 专门做数据面板的 KPI 卡、迷你图、进度条参考 | Apache-2.0 |
| 组件参考 | Vercel Geist Design System（vercel.com/geist） | 字号、灰阶、按钮规范 | — |
| 动效参考 | Aceternity UI「3D Card」「Card Spotlight」、Magic UI「Magic Card」「Number Ticker」、React Bits「Tilted Card」 | 第 7 章三种效果的视觉参考，移植为原生 CSS/JS | MIT |
| 灵感 | Refero（refero.design）、Mobbin、Linear / Raycast / Vercel 后台 | 搜 "dashboard"、"analytics" 看真实产品截图 | — |

不引入新的 npm 依赖、不引入图表库：现有手写 SVG 图表足够，只需改成令牌配色 + 本 PRD 样式。

---

## 10. 实施分期

| 阶段 | 内容 | 产出 |
|---|---|---|
| **P0 地基** | 令牌（颜色/字号/间距/圆角/阴影/动效）、本地 Geist 字体、`icons.js`、`[data-theme]` 切换骨架；把 JS 里所有硬编码颜色改为 CSS 变量 | 全站换上新字体与颜色，布局暂不动 |
| **P1 组件** | KPI 卡、账号小卡、数据对、三级徽标、区块标题、分段器滑块、按钮、表格、提示框、空状态 | 大屏、复盘、团队页基本完成 |
| **P2 运营页** | emoji 全替换、优先处理卡合并与重排、AI 建议卡、发帖清单 | 运营页完成 |
| **P3 图表** | 柱状图、环形图、热力图、折线、迷你走势统一样式与悬停 | 全部图表一致 |
| **P4 动效 + 深色** | `fx.js` 倾斜/光斑/数字滚动/入场；深色主题逐页验收；kiosk 强制深色 | 完整交付 |

每个阶段结束都应可独立上线、不破坏现有功能。

---

## 11. 验收标准

1. **零 emoji**：`perl -CSD -ne 'print "$ARGV:$.\n" if /[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]/; close ARGV if eof' web/*.js` 为 0。
2. **零硬编码颜色**：`grep -E "#[0-9a-fA-F]{6}\b" web/*.js` 为 0（`icons.js` 许可声明除外）。
3. **字号收敛**：`mt.css` 中 `font-size` 只引用第 4.3 节的 8 个令牌。
4. **离线可用**：断网刷新页面，Geist 字体仍然生效（来自 `web/fonts/`）。
5. **对比度**：正文与 `--text-3` 文字在浅/深两套主题下都 ≥ 4.5:1。
6. **动效**：KPI 卡与账号小卡悬停 180ms 内完成放大上浮；系统开启"减少动态效果"后无倾斜与光斑；触屏设备无倾斜。
7. **主题**：默认白天浅色，支持一键切换为星辰深色（`light` / `dark`），刷新后记住选择。
8. **内容不丢**：改版前后同一数据下，每个页面展示的指标项一一对应（合并的重复卡片可展开看到每个账号）。
9. `npm test` 全部通过；重启守护服务后 `127.0.0.1:8791` 正常访问。
10. **主观验收**：用户对比 T3 Code 星辰版截图，认可"质感在同一档次"。
