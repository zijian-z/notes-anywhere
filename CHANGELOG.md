# Changelog

本项目的所有显著变更都记录在此文件中。
格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.4] - 2026-12-04

- 右侧划线列表与居中详情独立显示；纯划线仅定位原文，已有批注或对话才打开详情，支持主动发起 AI 讨论。

## [0.1.3] - 2026-12-04

- 批注与 AI 讨论使用居中悬浮面板，回复独立滚动，固定顶部标题和底部输入框；支持返回本页划线列表、点击外部关闭和窄屏适配。

## [0.1.2] - 2026-12-04

- 正文划线改为透明背景的彩色下划线，定位时仅短暂加粗线条，保留原文排版。

## [0.1.1] - 2026-12-04

- 修复插件 JSON 请求重复序列化和批注颜色样式。
- 默认关闭 workers.dev 与 Preview URLs，由部署者在控制台绑定自定义域名。

## [0.1.0] - 2026-12-04

首个可用版本。

### 新增

- Chrome 插件（MV3）：任意网页选中划线（4 色）、本地批注、AI 多轮讨论；Shadow DOM 隔离 UI，深色模式自适应；SPA 路由与懒加载内容适配；站点级停用；`Alt+N` 快捷键与工具栏角标。
- 三级文本锚定（TextQuote / TextPosition / diff-match-patch 模糊匹配），正文改动后自动重定位，漂移状态回写后端。
- Cloudflare Worker 后端：Token 鉴权、CORS、批注 CRUD（幂等创建）、AI 讨论轮次状态机（pending / failed / complete + 60s 租约）、按站点聚合、全量导出；OpenAI 兼容模型接口（HTTPS 强制，回环调试例外）。
- Cloudflare 一键部署：自动创建和绑定 D1、应用数据库迁移；部署时设置独立的访问令牌，AI 配置可选。
- 测试：锚定与 URL 归一化单测；后端 API e2e（wrangler dev + mock 模型服务）；插件手动测试页。
