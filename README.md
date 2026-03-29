# Pichat

这个仓库现在有两个可运行入口：

- `pichat`：一个可直接使用的 CLI coding agent
- `pi-docs-agent` demo：一个专门回答 Pi 框架文档问题的最小示例

`pichat` 会把当前仓库当工作区，给模型提供常用编码工具：

- `list_files`
- `search_files`
- `read_file`
- `write_file`
- `edit_file`
- `bash`

如果仓库里有 `docs/pi-official/`，它还会额外提供：

- `list_docs`
- `read_doc`
- `search_docs`

## 环境要求

- Node.js `>= 20`
- 一个可用的 LLM API key

默认使用 OpenAI：

```bash
cp .env.example .env
# 然后编辑 .env，或者直接 export
export OPENAI_API_KEY=your_openai_api_key
```

也可以切到其他 Pi 支持的 provider，只要设置对应环境变量，并覆盖：

```bash
export PI_PROVIDER=anthropic
export PI_MODEL=claude-sonnet-4-20250514
export ANTHROPIC_API_KEY=your_anthropic_api_key
```

## 安装

```bash
npm install
```

## 运行 CLI coding agent

```bash
npm run cli
```

单次执行：

```bash
npm run cli -- "帮我看看这个仓库缺什么基础文件"
```

指定模型：

```bash
npm run cli -- --provider anthropic --model claude-sonnet-4-20250514
```

帮助：

```bash
npm run cli -- --help
```

## CLI 里的内置命令

```text
/help
/reset
/tools
/pwd
/exit
```

## 安全文档

`bash` 工具默认会拦截明显危险的命令，比如：

- `sudo`
- `git reset --hard`
- 危险 `rm -rf`

如果你明确要放开，可以：

```bash
npm run cli -- --unsafe-bash
```

或者：

```bash
export PICHAT_ALLOW_UNSAFE_BASH=1
```

## 可用脚本

```bash
npm run build
npm run typecheck
npm run cli
npm run cli -- "你的问题"
npm run demo -- "你的问题"
```

## 代码结构

- `src/pichat.ts`: CLI coding agent
- `src/pi-docs-agent.ts`: 文档问答 demo
- `docs/pi-official/`: 本地镜像的 Pi 官方文档
- `docs/pi-agent-framework.md`: 中文调研与导读

## 说明

这个仓库主要展示四件事：

- 怎么把 `pi-agent-core` 做成一个实际可用的 CLI agent
- 怎么用 `@mariozechner/pi-ai` 选模型
- 怎么用 `@mariozechner/pi-agent-core` 建一个带工具的 agent
- 怎么给 agent 提供受限的本地知识工具，而不是直接开放整个文件系统
