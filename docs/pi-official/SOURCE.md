# Pi 官方文档来源说明

## Upstream

- Repository: `https://github.com/badlogic/pi-mono`
- Commit: `7d4faa080dd07676806db0f653ef3e08a0c0081f`
- Synced on: `2026-03-29`
- License: MIT

## 本地镜像范围

当前同步到本仓库的内容包括：

- monorepo 根 `README.md`
- upstream `LICENSE`
- `packages/*/README.md`
- `packages/coding-agent/docs/*.md`
- `packages/coding-agent/docs/images/*`

这意味着这里保留的是“官方说明文档”，不包含完整源码和示例代码目录。

## 为什么这样同步

Pi 的官方文档目前主要分散在 monorepo README 和 `packages/coding-agent/docs/` 下。为了方便离线阅读和后续继续整理，这里直接镜像了最关键的 Markdown 文档。

## 后续同步建议

如果你后面还想继续更新本地镜像，建议重新拉取 upstream 后，对照以下内容同步：

- `README.md`
- `LICENSE`
- `packages/agent/README.md`
- `packages/ai/README.md`
- `packages/coding-agent/README.md`
- `packages/coding-agent/docs/*.md`

同步后，把本文件里的 commit 和日期一起更新。
