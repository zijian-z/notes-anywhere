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

推荐使用 Cloudflare 一键部署（免费账号即可；不需要本地 Node.js）。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zijian-z/notes-anywhere/tree/main/backend)

1. 登录 Cloudflare 并授权 GitHub，按提示创建自己的后端仓库和 Worker。可以自定义 Worker 和 D1 名称。
2. D1 会自动创建并绑定到 `DB`；部署命令 `npm run deploy` 会应用远程迁移，无需手动建表或复制 database_id。
3. 在部署页面填写自己生成的长随机 `API_TOKEN`（例如 `openssl rand -hex 32`），保存好。若部署页面没有提示，到 Worker 的 Settings → Variables and Secrets 添加类型为 Secret 的 `API_TOKEN`。不要使用示例值或把令牌提交到 GitHub。
4. AI 是可选功能：不需要时留空；需要时配置 `AI_API_BASE_URL`、`AI_MODEL` 和 Secret `AI_API_KEY`。
5. 部署成功后复制 Worker 地址（形如 `https://notes-anywhere.<你的子域>.workers.dev`）。

按钮只复制 `backend/` 到你自己的后端仓库；浏览器插件仍从本仓库下载并按下一节安装。

#### 已有 GitHub 仓库 / Cloudflare 控制台连接部署

在 Workers & Pages 创建 Worker 并连接仓库（不是 Pages 项目），在构建设置中使用：

| 设置 | 值 |
| --- | --- |
| Root directory | `backend`（如果使用上述按钮创建的独立后端仓库，则为根目录） |
| Build command | 留空（Workers Builds 自动安装依赖） |
| Deploy command | `npm run deploy` |
| Production branch | `main`（或你的生产分支） |

不要把生产部署命令配置到非生产分支；不需要预览时关闭非生产分支构建。自定义构建 API Token 需有 Workers Scripts Edit 和 D1 Edit 权限。运行时 Secret 在 Worker 设置中配置，不是 Build 环境变量。

#### 命令行部署

前置条件：[Node.js 22+](https://nodejs.org/) 和 Cloudflare 账号。

```bash
cd backend
npm ci
npm run setup
```

首次运行会检查登录、部署 Worker（自动创建或复用 D1）、应用迁移，并生成随机 API_TOKEN（已存在则保留）；可选配置 AI。之后更新只需：

```bash
npm run deploy
```

非交互 CI 使用 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 认证并运行 `npm run deploy`，运行时 API_TOKEN 在控制台提前配置。若用 `npm run setup` 非交互首次初始化，需提供 `NA_API_TOKEN`，不会在日志中打印该令牌。AI 可通过控制台配置，或通过 setup 的交互选项 / `NA_AI_BASE_URL`、`NA_AI_MODEL`、`NA_AI_API_KEY`（三项同时提供）；setup 将 AI 配置作为运行时 Secret 保存。若已在 Wrangler 的 vars 中管理 AI 地址和模型，继续用原方式管理，不要混用。

#### 已部署实例升级

不要删除已有 D1。升级前在 Worker 的 Settings → Bindings 确认 `DB` 对应的库；默认名称为 `notes-anywhere`。若曾改名或指定了不同数据库，请保留自己的真实 `database_name` 和 `database_id`，确保部署及迁移指向原库。公共模板故意省略 ID，Wrangler 可能在本地自动回填，不需要提交到公共上游仓库。迁移可重复执行，不会清空历史批注。已有 Cloudflare 构建配置需手动把 Deploy command 从 `npx wrangler deploy` 改为 `npm run deploy`。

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
| `AI_API_BASE_URL` | Text / Secret | 问 AI | OpenAI 兼容基地址（`/chat/completions` 会被自动追加）。仅允许 https（本地回环 http 除外） |
| `AI_MODEL` | Text / Secret | 问 AI | 模型 ID |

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
  scripts/setup.sh    CLI 初始化（可选）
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
