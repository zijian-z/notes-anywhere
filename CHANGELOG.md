# Changelog

本项目的所有显著变更都记录在此文件中。
格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-04

首个可用版本。

### 新增

- Chrome 插件（MV3）：任意网页选中划线（4 色）、本地批注、AI 多轮讨论；Shadow DOM 隔离 UI，深色模式自适应；SPA 路由与懒加载内容适配；站点级停用；`Alt+N` 快捷键与工具栏角标。
- 三级文本锚定（TextQuote / TextPosition / diff-match-patch 模糊匹配），正文改动后自动重定位，漂移状态回写后端。
- Cloudflare Worker 后端：Token 鉴权、CORS、批注 CRUD（幂等创建）、AI 讨论轮次状态机（pending / failed / complete + 60s 租约）、按站点聚合、全量导出；OpenAI 兼容模型接口（HTTPS 强制，回环调试例外）。
- 一键初始化脚本 `npm run setup`：登录引导、创建/复用专用 D1（仅操作 `notes-anywhere`）、回填 `database_id`、远程建表、生成 `API_TOKEN`、可选配置 AI、部署；幂等可重复。
- 测试：锚定与 URL 归一化单测；后端 API e2e（wrangler dev + mock 模型服务）；插件手动测试页。
