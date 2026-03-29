# Pi Agent 框架调研与上手

## 先说结论

`Pi` 不是单一包，而是一套 TypeScript / Node.js 为主的 agent 工具链，官方 monorepo 是 `badlogic/pi-mono`。做 agent 开发时，最核心的是三层：

- `@mariozechner/pi-ai`：统一多模型、多 Provider 的 LLM 接口层。
- `@mariozechner/pi-agent-core`：真正的 agent runtime，负责消息状态、工具调用、事件流和多轮循环。
- `@mariozechner/pi-coding-agent`：现成的 CLI / SDK / 扩展系统，适合直接嵌入或二次定制。

官方文档并不是一个单独维护的大型 docs 站，主要分散在 monorepo 的 `README` 和 `packages/coding-agent/docs/*.md`。我已经把这些官方 Markdown 文档镜像到本仓库的 `docs/pi-official/` 下了。

## 该选哪一层

### 1. 只想统一调用模型和工具

用 `@mariozechner/pi-ai`。

适合：

- 你已经有自己的 agent loop。
- 你只需要 provider 抽象、流式输出、tool calling、usage/cost 统计。
- 你想自己控制上下文拼装和工具执行。

### 2. 想自己搭一个完整 agent runtime

用 `@mariozechner/pi-ai` + `@mariozechner/pi-agent-core`。

适合：

- 你需要真正的多轮 agent 循环。
- 你需要工具执行、tool result 注入、事件订阅、steer / follow-up。
- 你想保留自己 UI，但不想从零写 agent state machine。

### 3. 想直接用现成 agent，并能扩展

用 `@mariozechner/pi-coding-agent`。

适合：

- 你想直接拿到可运行的 coding agent。
- 你需要 session、树状分支、compaction、extensions、skills、themes、packages。
- 你未来可能要做自己的 CLI、TUI、或者把 Pi 嵌进现有系统里。

## 推荐理解顺序

1. 先看 `pi-ai`，理解它怎么定义模型、消息、工具和流。
2. 再看 `pi-agent-core`，理解 agent loop 怎么把 tool call 跑起来。
3. 最后看 `pi-coding-agent`，理解官方是如何把 runtime 包成可交互产品的。

## 最小可用接入方式

如果你是“要做自己的 agent 应用”，建议从这一组开始：

```bash
npm install @mariozechner/pi-ai @mariozechner/pi-agent-core
```

最小示例：

```ts
import { Agent, type AgentTool } from "@mariozechner/pi-agent-core";
import { Type, getModel } from "@mariozechner/pi-ai";

const timeTool: AgentTool = {
  name: "get_time",
  label: "Get Time",
  description: "Get the current time for a timezone",
  parameters: Type.Object({
    timezone: Type.Optional(Type.String({ description: "IANA timezone" })),
  }),
  async execute(_toolCallId, args) {
    const timezone = args.timezone ?? "Asia/Shanghai";
    const text = new Date().toLocaleString("zh-CN", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "long",
    });

    return {
      content: [{ type: "text", text }],
      details: { timezone },
    };
  },
};

const agent = new Agent({
  initialState: {
    systemPrompt: "You are a helpful assistant.",
    model: getModel("openai", "gpt-4o-mini"),
    tools: [timeTool],
  },
});

agent.subscribe((event) => {
  if (
    event.type === "message_update" &&
    event.assistantMessageEvent.type === "text_delta"
  ) {
    process.stdout.write(event.assistantMessageEvent.delta);
  }
});

await agent.prompt("告诉我上海现在几点");
```

这套 API 的关键点是：

- `pi-ai` 负责拿模型和定义工具 schema。
- `Agent` 负责消息状态、LLM 调用、工具执行和后续继续对话。
- 你只需要订阅事件流，把输出渲染到自己的 UI 或日志系统里。

## Pi Agent Core 的关键扩展点

### 1. `transformContext`

在发给模型之前，对上下文做裁剪、补充或压缩。

适合：

- 自定义 RAG 注入
- 上下文裁剪
- 长会话压缩

### 2. `convertToLlm`

如果你在 agent 内部维护了自定义消息类型，需要在真正请求模型前把它们转换成标准 LLM message。

适合：

- UI 专用消息
- 系统内部通知消息
- 业务层自定义 message role

### 3. `beforeToolCall` / `afterToolCall`

这是做安全门、审计和工具结果重写的关键钩子。

适合：

- 拦截危险命令
- 对工具参数做最终审查
- 给工具结果追加审计信息

### 4. `steer()` / `followUp()`

Pi 把“运行中插话”和“完成后追加任务”分成了两条队列：

- `steer()`：当前 assistant turn 跑完已有工具后插入新的用户消息。
- `followUp()`：等 agent 全部停下来后，再继续下一个任务。

这个设计比只塞一个简单 message queue 更清晰，适合长任务和工具链执行。

## 事件流怎么理解

用 `agent.prompt()` 触发一次请求时，官方事件流大致是：

1. `agent_start`
2. `turn_start`
3. `message_start` / `message_update` / `message_end`
4. 如果模型发起工具调用，再触发 `tool_execution_start` / `tool_execution_update` / `tool_execution_end`
5. 工具结果作为 `toolResult` 回到上下文
6. 进入下一轮 `turn_start`
7. 最终 `turn_end` 和 `agent_end`

如果你在做前端或 TUI，这套事件足够把“流式文本、思考块、工具状态、结果面板”都渲染出来。

## 如果你更想直接嵌入 Pi SDK

`pi-coding-agent` 已经把很多你自己迟早会补的东西做好了：

- 认证和模型注册
- session 管理
- 技能、扩展、prompt templates
- compaction
- tree / fork / resume
- 命令系统和 TUI 集成

最小示例：

```ts
import {
  AuthStorage,
  createAgentSession,
  ModelRegistry,
  SessionManager,
} from "@mariozechner/pi-coding-agent";

const authStorage = AuthStorage.create();
const modelRegistry = new ModelRegistry(authStorage);

const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  authStorage,
  modelRegistry,
});

session.subscribe((event) => {
  if (
    event.type === "message_update" &&
    event.assistantMessageEvent.type === "text_delta"
  ) {
    process.stdout.write(event.assistantMessageEvent.delta);
  }
});

await session.prompt("What files are in the current directory?");
```

如果你未来需要下面这些能力，直接从 `pi-coding-agent` 起步更省事：

- 内置命令和交互界面
- 扩展系统
- 技能系统
- 项目级 / 全局配置
- 持久化 session

## 我对这个框架的判断

优点：

- 分层清楚，`pi-ai` 和 `pi-agent-core` 可以独立用。
- 对 agent 场景很实用，尤其是工具调用和事件流设计。
- `pi-coding-agent` 的扩展点很多，适合做私有化定制。

注意点：

- 官方文档目前主要靠 README 和分散的 Markdown，不像 LangGraph / Mastra 那样有统一门户。
- 偏 Node.js / TypeScript 生态，不适合多语言团队直接共用一套 runtime。
- 很多高级能力是在 `pi-coding-agent` 这一层，不是在 `pi-agent-core` 单包里直接开箱。

## 建议你的落地路线

如果你要在这个仓库里继续往前做，我建议按下面路线：

1. 先决定你是要“做自己的 agent app”，还是“直接基于 Pi coding agent 改”。
2. 如果是前者，先用 `pi-ai + pi-agent-core` 跑通一个带 1 到 2 个工具的最小 agent。
3. 如果你已经需要 session、技能、扩展、树状对话、配置系统，就直接研究 `pi-coding-agent`。

## 相关官方文档入口

- 本地官方索引：`docs/pi-official/INDEX.md`
- 根说明：`docs/pi-official/README.md`
- LLM 层：`docs/pi-official/packages/ai/README.md`
- Agent runtime：`docs/pi-official/packages/agent/README.md`
- Coding agent：`docs/pi-official/packages/coding-agent/README.md`
- SDK：`docs/pi-official/packages/coding-agent/docs/sdk.md`
- Extensions：`docs/pi-official/packages/coding-agent/docs/extensions.md`
