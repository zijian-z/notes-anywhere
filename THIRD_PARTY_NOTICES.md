# 第三方声明（Third-Party Notices）

本项目自带（vendored）以下第三方库，许可证原文见同目录：

| 库 | 版本 | 用途 | 许可证 |
| --- | --- | --- | --- |
| [diff-match-patch](https://github.com/google/diff-match-patch) | 1.0.5 | 正文变化后的模糊重定位 | Apache License 2.0（[原文](extension/vendor/licenses/diff-match-patch-LICENSE)） |
| [markdown-it](https://github.com/markdown-it/markdown-it) | 14.1.0 | 渲染 AI 回复的 Markdown | MIT（[原文](extension/vendor/licenses/markdown-it-LICENSE)） |

其中 `diff-match-patch` 仅在外层追加了 UMD 包装以便同时作为浏览器内容脚本与 CommonJS 模块加载，库本体代码未做任何修改。
