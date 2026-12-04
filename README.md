# Notes Anywhere

在**任意网页**上划线、写批注、和 AI 讨论选中内容的 Chrome 插件。数据保存在你自己部署的 Cloudflare 后端（Worker + D1），不依赖任何第三方托管服务。

```
选中一段话 → 工具条弹出 → 划线（4 色）/ 写批注 / 问 AI
                                │
                                ▼
刷新页面、隔几天回来，甚至正文被网站改动过 ── 高亮依然回到原位
```

## 功能

- **任意网站可用**：新闻、文档、论坛、博客……选中文字即出现工具条；四色划线、纯本地批注（不发给 AI）、与 AI 多轮讨论三种玩法。
- **稳定回原位（锚定）**：保存 W3C TextQuote / TextPosition 选择器（原文 + 前后上下文 + 位置），加载时三级匹配：原位精确 → 全文找原文按上下文择优 → diff-match-patch 模糊匹配。正文轻度改版后仍能定位（标记为“模糊”），彻底消失才进入“未定位”，数据不丢。
- **AI 讨论**：问题与回复多轮保存在后端，回复在 Worker 端后台生成（`ctx.waitUntil`），浏览器轮询自动刷新；失败可重试。API Key 只存在 Worker 运行时，不下发浏览器。
- **SPA 适配**：监听 `pushState` / `replaceState` / `popstate`，路由变化自动切换到新页面的批注；懒加载内容到位后自动重锚“未定位”的批注。
- **样式隔离**：全部 UI 放在 Shadow DOM（adoptedStyleSheets），高亮样式 `!important` 注入，与站点样式互不干扰；自动适配深色模式。
- **数据自主**：单文件 Worker + D1，无第三方依赖；`/api/export` 一键导出全部批注与讨论（JSON）。
- **站点开关**：弹窗一键停用/启用当前站点；快捷键 `Alt+N` 开关侧栏。

## 架构

```
┌─────────────────────── 浏览器 ───────────────────────┐
│  内容脚本（每个页面）                                  │
│   · 文本索引 / 三级锚定 / 高亮 mark                    │
│   · Shadow DOM UI：工具条、侧栏、讨论面板、批注对话框    │
│           │ chrome.runtime.sendMessage                │
│           ▼                                           │
│  Service Worker（后台代理请求，持有 Token）             │
└───────────────────────┬───────────────────────────────┘
                        │ HTTPS + Bearer Token（CORS）
                        ▼
┌────────────── Cloudflare Worker + D1 ────────────────┐
│  批注 CRUD · 讨论轮次状态机（pending/failed/complete）  │
│  AI 生成（OpenAI 兼容接口，任何厂商）                   │
└──────────────────────────────────────────────────────┘
```

## 快速开始

### 1. 部署后端

前置条件：[Node.js 22+](https://nodejs.org/)、一个免费的 [Cloudflare 账号](https://dash.cloudflare.com/sign-up)。

```bash
cd backend
npm install
npm run setup
```

`npm run setup` 一条命令完成全部首次初始化（幂等，可重复执行）：

1. 引导 `wrangler login` 浏览器授权；
2. 查找/创建**专用** D1 数据库 `notes-anywhere`（只操作这个名字的库，不会触碰账号内其他数据库），并把 `database_id` 回填到 `wrangler.jsonc`；
3. 部署 Worker；
4. 远程执行 `migrations/` 建表；
5. 生成随机 `API_TOKEN` 存为 secret（终端打印一次，妥善保存，插件里要填同一个值）；
6. 可选配置 AI：`AI_API_BASE_URL` / `AI_MODEL` 写入 `wrangler.jsonc` 的 `vars`，`AI_API_KEY` 存为 secret。

如果你配置了 CI 自动部署，完成后提交推送这次生成的 `wrangler.jsonc` 改动，让 CI 绑定同一个库：

```bash
git add wrangler.jsonc && git commit -m "chore: 绑定 D1 database_id" && git push
```

不想跑脚本也可以手动执行等价步骤：

```bash
npx wrangler login
npx wrangler d1 create notes-anywhere         # 把输出里的 database_id 填入 wrangler.jsonc
npx wrangler deploy
npx wrangler d1 migrations apply DB --remote   # 建表
npx wrangler secret put API_TOKEN              # 自签长随机串，如 openssl rand -hex 32
# AI（可选）：AI_API_BASE_URL / AI_MODEL 直接写在 wrangler.jsonc 的 vars（明文、非机密）
#            AI_API_KEY 用 npx wrangler secret put AI_API_KEY
```

部署完成后会得到形如 `https://notes-anywhere.<你的子域>.workers.dev` 的地址。`AI_*` 三项不配置时划线/批注可用，仅“问 AI”不可用。

### 2. 安装插件（开发者模式加载）

1. 打开 `chrome://extensions`，右上角开启 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本仓库的 `extension/` 目录。
3. 点击插件图标 → **去配置**，填入后端地址和 `API_TOKEN`，点 **测试连接** 看到绿色提示即可。

### 3. 开始使用

1. 打开任意网页，选中一段文字。
2. 工具条出现：四个色块快速划线；**批注** 写只保存给自己的笔记；**问 AI** 发起讨论。
3. 点页面中的高亮或右下角按钮（`Alt+N`）打开侧栏，集中查看本页全部批注与讨论。

本地体验可先跑一个测试页：`python3 -m http.server` 后访问 [`test/fixtures/sample.html`](test/fixtures/sample.html)（页内附验证清单）。

## 配置参考

### 后端环境变量

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `API_TOKEN` | Secret | ✅ | 访问令牌。插件与后端共用，泄漏即换 |
| `AI_API_KEY` | Secret | 问 AI | 模型供应商 API Key |
| `AI_API_BASE_URL` | Text | 问 AI | OpenAI 兼容基地址（`/chat/completions` 会被自动追加）。仅允许 https（本地回环 http 除外） |
| `AI_MODEL` | Text | 问 AI | 模型 ID |

### 插件设置（选项页）

| 设置 | 说明 |
| --- | --- |
| 后端地址 | Worker 的 URL |
| API Token | 与后端 `API_TOKEN` 一致 |
| 停用的站点 | 在这些 origin 上完全不加载；可从弹窗快速切换 |

## API

所有接口以 `Authorization: Bearer $API_TOKEN` 鉴权（`/api/health` 除外），返回 JSON，带 CORS 头。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 存活检查（无鉴权） |
| GET | `/api/me` | 当前身份与 AI 是否已配置 |
| GET | `/api/annotations?url=` | 某页面的批注列表（url 为归一化后的值） |
| POST | `/api/annotations` | 新建批注（支持 `client_id` 幂等重试） |
| PATCH | `/api/annotations/:id` | 修改 note / color / resolved |
| DELETE | `/api/annotations/:id` | 软删除（连带头走讨论） |
| POST | `/api/annotations/status` | 前端回写锚定状态（anchored / fuzzy / orphaned） |
| GET / POST | `/api/annotations/:id/discussion` | 读取讨论轮次 / 提交问题并触发后台生成 |
| GET | `/api/discussions?url=` | 本页各批注的讨论摘要（用于列表徽标与轮询） |
| GET | `/api/sites` | 按站点聚合的批注统计 |
| GET | `/api/export` | 导出全部数据（`?include_deleted=1` 含已删除） |

## 锚定原理

每条批注同时保存三种定位信息：

1. **TextPositionSelector**：创建时选中文字在页面可见正文全文中的起止偏移；
2. **TextQuoteSelector**：原文本身 + 前后各 32 字上下文；
3. 最近上级标题、归一化 URL、页面标题。

加载时的三级匹配：原位精确命中（含上下文校验）→ 全文搜索原文、按上下文相似度与距离原位加权择优 → diff-match-patch 模糊匹配首尾片段（要求正文相似度 ≥ 0.6 且上下文相似度达标）。结果分为 `anchored` / `fuzzy` / `orphaned` 并回写后端，站点改版导致的“漂移”一目了然。

URL 归一化：去掉 hash 与 `utm_*`、`fbclid`、`gclid` 等常见跟踪参数，避免换一次推广链接批注就“消失”。

## 本地开发与测试

```bash
# 后端：本地开发（wrangler dev + 本地 D1）
cd backend
cp .dev.vars.example .dev.vars      # 填入本地变量
npm run db:migrate:local
npm run dev                          # http://127.0.0.1:8787

# 锚定算法单测（无依赖）
node --test test/anchor.test.mjs

# 后端 API e2e（自动起 wrangler dev + mock 模型服务，覆盖鉴权/CRUD/AI/导出/CORS）
cd backend && npm test

# 重新生成图标
node scripts/generate-icons.mjs
```

插件改动后在 `chrome://extensions` 点击刷新即可；如需在本地文件页面上测试，请在插件详情里开启“允许访问文件网址”。

## 隐私与安全

- 划线、批注与讨论数据只存在于**你的** D1 数据库；本插件与仓库作者的服务器不发生任何交互。
- 网络请求只发往你在选项页配置的后端地址，全部经 Service Worker 携带 Token 直连。
- **问 AI** 时会把你选中的原文、页面标题/URL、所在小节标题和你的问题发给**你配置的模型供应商**（由你的 Worker 转发）；纯划线和批注不经过模型。
- Token 泄漏的后果是他人可访问你的批注数据，发现异常后 `wrangler secret put API_TOKEN` 换新即可。
- AI 回复以 Markdown 渲染，禁用 HTML 与图片，链接强制 `rel=noopener` 新窗口打开。

## 项目结构

```
extension/            Chrome 插件（MV3，无构建步骤）
  content/annotate.js 内容脚本主体（划线/批注/讨论 UI 与状态机）
  content/anchor.js   纯文本锚定算法（浏览器与单测共用）
  content/content.css 高亮样式（注入页面，!important）
  background/         Service Worker：API 代理、角标、快捷键
  options/ popup/     选项页与弹窗
  vendor/             diff-match-patch、markdown-it（含许可证）
backend/              Cloudflare Worker + D1（无运行时依赖）
  src/worker.js       路由、鉴权、CRUD、讨论状态机
  src/ai.js           OpenAI 兼容接口调用
  migrations/         D1 迁移
test/                 锚定单测、API e2e、手动测试页
scripts/              图标生成
```

## 路线图

- [ ] 多用户（注册令牌 + 按 owner 隔离，schema 已预留 owner 字段）
- [ ] 侧栏“全部站点”视图（`/api/sites` 已就绪）
- [ ] 导出 Markdown / 与 Obsidian 等笔记工具联动
- [ ] iframe 内选中、PDF 支持
- [ ] 发布到 Chrome Web Store

## 许可证

[MIT](LICENSE)。第三方库声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
