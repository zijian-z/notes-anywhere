# Notes Anywhere

在**任意网页**上划线、写批注、和 AI 讨论选中内容的 Chrome 插件。批注数据保存在你自己部署的 Cloudflare 后端（Worker + D1）；主动使用 AI 功能时，相关内容会发送给你配置的模型供应商。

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
- **样式隔离**：全部 UI 放在 Shadow DOM（adoptedStyleSheets），正文仅显示彩色下划线，无背景填充；划线样式 `!important` 注入，与站点样式互不干扰；自动适配深色模式。
- **数据自主**：单文件 Worker + D1，无第三方依赖；`/api/export` 一键导出全部批注与讨论（JSON）。
- **笔记总览**：点击插件图标 → 打开笔记总览，查看全部网页、划线数、含文字批注/AI 讨论的划线数与最近更新时间；按 URL/标题关键词或站点聚合，搜索、排序、点击标题在新标签页打开原文。分类规则每行填写 `分类名: 关键词, 关键词`，按第一条匹配归类，未命中进入未分类；规则仅保存在当前浏览器。新版后端通过 `/api/pages` 提供轻量统计，旧版后端自动回退到 `/api/export`（数据较多时建议更新后端），无需迁移数据库。
- **站点开关**：弹窗一键停用/启用当前站点；快捷键 `Alt+N` 开关右侧划线列表。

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

### 1. 一键部署后端

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zijian-z/notes-anywhere/tree/main/backend)

1. 点击上方按钮，登录 Cloudflare、授权 GitHub，选择自己的仓库名称和 Worker 名称。
2. 在部署页面填写 `API_TOKEN`：自己生成一个长随机字符串（例如使用 `openssl rand -hex 32`），妥善保存，稍后插件会用到同一个值。
3. 保持自动识别的部署命令 `npm run deploy`，点击部署。Cloudflare 会自动创建 D1、绑定为 `DB`，部署 Worker 并执行数据库迁移。
4. 部署成功后，在 Worker 的 Settings → Domains & Routes（或 Domains）→ Add → Custom Domain 添加自己的域名，例如 `notes.example.com`（域名需已托管在 Cloudflare）。
5. 复制自定义地址 `https://notes.example.com`，访问其 `/api/health`，看到 `"ok": true` 即表示后端已就绪。

默认关闭 `workers.dev` 和 Preview URLs，仅通过自定义域名访问。公共模板不写死任何域名；自定义域名由部署者在控制台管理，后续代码部署不覆盖该配置。未添加域名之前，后端没有公开访问地址。若不需要非生产分支预览构建，可在 Workers Builds 中关闭。

无需安装 Node.js、手动创建数据库、填写数据库 ID 或执行 SQL；需要拥有一个托管在 Cloudflare 的自定义域名。后续向自己部署的后端仓库推送代码时，同一部署命令会自动应用新的迁移。

如需 AI 讨论功能，在 Worker → Settings → Variables and Secrets 添加下面三项运行时配置。只使用划线和批注时不需要添加。

| 名称 | 类型 | 示例 |
| --- | --- | --- |
| `AI_API_BASE_URL` | Text | `https://api.deepseek.com` |
| `AI_MODEL` | Text | `deepseek-chat` |
| `AI_API_KEY` | Secret | 你自己的模型供应商 API Key |

一键部署会将独立的 `backend/` 复制到你自己的 GitHub 仓库，不会修改本项目。浏览器插件从本项目下载并按下一节安装。

### 2. 安装插件（开发者模式加载）

1. [下载项目 ZIP](https://github.com/zijian-z/notes-anywhere/archive/refs/heads/main.zip) 并解压。
2. 打开 `chrome://extensions`，右上角开启 **开发者模式**，点击 **加载已解压的扩展程序**，选择解压后的 `extension/` 目录。
3. 点击插件图标 → **去配置**，填入后端地址和 `API_TOKEN`，点 **测试连接** 看到绿色提示即可。

### 3. 开始使用

1. 打开任意网页，选中一段文字。
2. 工具条出现：点击 **划线** 直接保存黄色下划线（也可选择其他三个颜色），正文背景不变，不需要填写任何想法；点击 **问 AI** 会直接保存黄色划线并打开讨论，只有发送问题才调用模型。**批注** 为可选功能。
3. 右下角按钮（`Alt+N`）打开右侧划线列表。点击任意划线或列表条目会定位原文；纯划线不弹出详情，可点击「问 AI」发起讨论。已有批注或 AI 对话时才打开居中阅读详情，回复可独立滚动，输入框固定。关闭详情可继续浏览右侧列表，点击普通正文或页面空白处收起面板。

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

在插件选项的「AI 导读」中可以保存最多 2000 字符的自定义提示词（本机保存，留空使用默认提示词）。从插件弹窗点击「AI 导读」打开本页导读，读取缓存不会调用模型；点击生成才会提交页面正文和提示词。不同提示词使用不同的缓存。

| 设置 | 说明 |
| --- | --- |
| 后端地址 | Worker 的 URL |
| API Token | 与后端 `API_TOKEN` 一致 |
| 停用的站点 | 在这些 origin 上完全不加载；可从弹窗快速切换 |

## API

所有接口以 `Authorization: Bearer $API_TOKEN` 鉴权（`/api/health` 除外），返回 JSON，带 CORS 头。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 后端就绪检查（D1 表与访问令牌已配置，无鉴权） |
| GET | `/api/me` | 当前身份与 AI 是否已配置 |
| GET | `/api/annotations?url=` | 某页面的批注列表（url 为归一化后的值） |
| POST | `/api/annotations` | 新建批注（支持 `client_id` 幂等重试） |
| PATCH | `/api/annotations/:id` | 修改 note / color / resolved |
| DELETE | `/api/annotations/:id` | 软删除（连带删除讨论） |
| POST | `/api/annotations/status` | 前端回写锚定状态（anchored / fuzzy / orphaned） |
| GET / POST | `/api/annotations/:id/discussion` | 读取讨论轮次 / 提交问题并触发后台生成 |
| GET | `/api/discussions?url=` | 本页各批注的讨论摘要（用于列表徽标与轮询） |
| GET / POST | `/api/page-guide?hash=` | 读取或生成页面导读。POST 接收 `{text, prompt?}`，缓存保存哈希与导读，不保存原始正文或提示词。自定义提示词时哈希为 SHA-256(UTF-8(JSON.stringify([text, prompt])))，无提示词时沿用正文哈希 |
| GET | `/api/pages` | 按归一化 URL 聚合全部未删除划线，统计文字批注和 AI 讨论（按划线计数） |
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

开发者需要 Node.js 22+。以下命令均从项目根目录执行：

```bash
cd backend
npm ci
cp .dev.vars.example .dev.vars   # 填写本地 API_TOKEN；AI 配置可选
npm run dev                     # 自动建表，http://127.0.0.1:8787
npm test                        # 另一个终端执行，自动启动独立本地测试服务
cd ..

node --test test/*.test.mjs
node scripts/generate-icons.mjs
```

本地 AI 调试可在 `backend/.dev.vars` 中另加 `AI_API_BASE_URL`、`AI_MODEL`、`AI_API_KEY`。不要提交此文件。

插件改动后在 `chrome://extensions` 点击刷新即可；如需在本地文件页面上测试，请在插件详情里开启“允许访问文件网址”。

## 隐私与安全

- 划线、批注与讨论数据只存在于**你的** D1 数据库；本插件与仓库作者的服务器不发生任何交互。
- 网络请求只发往你在选项页配置的后端地址，全部经 Service Worker 携带 Token 直连。
- **问 AI** 时会把你选中的原文、页面标题/URL、所在小节标题和你的问题发给**你配置的模型供应商**（由你的 Worker 转发）；纯划线和批注不经过模型。
- **AI 页面导读**：宿主网页可使用通用 `/api/page-guide` 接口。查询缓存仅发送正文与可选提示词计算出的 SHA-256；用户主动生成时才提交正文和可选提示词，由 Worker 发送给配置的模型供应商。导读接口不需要页面 URL、标题或文件名；当前缓存仅保存哈希、状态、生成结果和时间，不保存原始正文或提示词。生成结果可能包含原文片段，模型供应商的数据保留政策另行适用。请勿对不适合发送给模型的内容生成导读。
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
  migrations/         D1 迁移（部署自动执行）
  test/               后端 API e2e
test/                 锚定与 API 代理单测、手动测试页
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

## 网站内嵌

运行 `node scripts/build-web.mjs <assets-dir>` 生成嵌入资源及笔记总览。宿主站在
`<html>` 设置 `data-notes-anywhere`，在正文容器设置 `data-notes-anywhere-content`。
加载 `annotate.css`，在正文渲染完成后加载带 `data-notes-anywhere-entry` 的经典脚本
`annotate.js`。同一页面上的插件会跳过注入。总览可部署在同域任意目录，保留其相对资源路径。

网站直接连接 Notes Anywhere 后端。用户通过总览的「连接设置」或阅读页的批注按钮填写后端地址和 API Token。浏览器按站点保存连接信息，站点构建无需任何 Notes Anywhere 密钥或数据库绑定。
