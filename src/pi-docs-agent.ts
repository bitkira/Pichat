import "dotenv/config";

import { Agent, type AgentTool } from "@mariozechner/pi-agent-core";
import { Type, getModel } from "@mariozechner/pi-ai";
import { promises as fs } from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const docsRoot = path.resolve(repoRoot, "docs", "pi-official");
const defaultPrompt = "用中文概述 Pi 框架的三层结构，并指出应该先看哪些官方文档。";

const listDocsParams = Type.Object({
  dir: Type.Optional(Type.String({ description: "Directory under docs/pi-official, defaults to '.'" })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of paths to return", minimum: 1, maximum: 200 })),
});

const readDocParams = Type.Object({
  filePath: Type.String({ description: "Relative file path under docs/pi-official" }),
  maxChars: Type.Optional(Type.Number({ description: "Maximum characters to return", minimum: 200, maximum: 20000 })),
});

const searchDocsParams = Type.Object({
  query: Type.String({ description: "Case-insensitive search query" }),
  limit: Type.Optional(Type.Number({ description: "Maximum matches to return", minimum: 1, maximum: 50 })),
});

function printHelp(): void {
  console.log(`Usage:
  npm run demo -- "你的问题"

Environment variables:
  OPENAI_API_KEY   Required for default provider=openai
  PI_PROVIDER      Default: openai
  PI_MODEL         Default: gpt-4o-mini

Examples:
  npm run demo -- "Pi agent core 的工具调用流程是什么？"
  PI_PROVIDER=anthropic PI_MODEL=claude-sonnet-4-20250514 npm run demo -- "Pi SDK 和 agent core 有什么区别？"
`);
}

function resolveDocsPath(relativePath: string): string {
  const resolved = path.resolve(docsRoot, relativePath);
  const relativeToRoot = path.relative(docsRoot, resolved);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    throw new Error("Path escapes docs/pi-official");
  }
  return resolved;
}

async function walkMarkdownFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return walkMarkdownFiles(fullPath);
      }
      if (entry.isFile() && entry.name.endsWith(".md")) {
        return [fullPath];
      }
      return [];
    }),
  );
  return nested.flat();
}

const listDocsTool: AgentTool<typeof listDocsParams, { dir: string; count: number }> = {
  name: "list_docs",
  label: "List Docs",
  description: "List files and directories under the local Pi official docs mirror",
  parameters: listDocsParams,
  async execute(_toolCallId, params) {
    const targetDir = params.dir ?? ".";
    const limit = params.limit ?? 50;
    const resolvedDir = resolveDocsPath(targetDir);
    const entries = await fs.readdir(resolvedDir, { withFileTypes: true });
    const lines = entries
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${path.relative(docsRoot, path.join(resolvedDir, entry.name)) || "."}`);

    return {
      content: [{ type: "text", text: lines.join("\n") || "(empty directory)" }],
      details: { dir: targetDir, count: lines.length },
    };
  },
};

const readDocTool: AgentTool<typeof readDocParams, { filePath: string; chars: number }> = {
  name: "read_doc",
  label: "Read Doc",
  description: "Read a markdown file from the local Pi official docs mirror",
  parameters: readDocParams,
  async execute(_toolCallId, params) {
    const resolvedPath = resolveDocsPath(params.filePath);
    const stat = await fs.stat(resolvedPath);
    if (!stat.isFile()) {
      throw new Error(`Not a file: ${params.filePath}`);
    }
    const raw = await fs.readFile(resolvedPath, "utf8");
    const maxChars = params.maxChars ?? 6000;
    const truncated = raw.slice(0, maxChars);

    return {
      content: [{ type: "text", text: truncated }],
      details: { filePath: params.filePath, chars: truncated.length },
    };
  },
};

const searchDocsTool: AgentTool<typeof searchDocsParams, { query: string; count: number }> = {
  name: "search_docs",
  label: "Search Docs",
  description: "Search markdown files in the local Pi official docs mirror",
  parameters: searchDocsParams,
  async execute(_toolCallId, params) {
    const query = params.query.trim().toLowerCase();
    const limit = params.limit ?? 10;
    if (!query) {
      throw new Error("query must not be empty");
    }

    const files = await walkMarkdownFiles(docsRoot);
    const matches: string[] = [];

    for (const file of files) {
      if (matches.length >= limit) break;
      const content = await fs.readFile(file, "utf8");
      const lower = content.toLowerCase();
      const matchIndex = lower.indexOf(query);
      if (matchIndex === -1) continue;

      const excerptStart = Math.max(0, matchIndex - 100);
      const excerptEnd = Math.min(content.length, matchIndex + query.length + 140);
      const excerpt = content.slice(excerptStart, excerptEnd).replace(/\s+/g, " ").trim();
      matches.push(`${path.relative(docsRoot, file)}\n${excerpt}`);
    }

    return {
      content: [{ type: "text", text: matches.join("\n\n---\n\n") || "No matches found." }],
      details: { query: params.query, count: matches.length },
    };
  },
};

function requireDefaultProviderKey(provider: string): void {
  if (provider === "openai" && !process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required when PI_PROVIDER is openai.");
  }
  if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is required when PI_PROVIDER is anthropic.");
  }
  if (provider === "google" && !process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is required when PI_PROVIDER is google.");
  }
}

async function main(): Promise<void> {
  const [firstArg, ...restArgs] = process.argv.slice(2);
  if (firstArg === "--help" || firstArg === "-h") {
    printHelp();
    return;
  }

  const provider = process.env.PI_PROVIDER ?? "openai";
  const modelId = process.env.PI_MODEL ?? "gpt-4o-mini";
  requireDefaultProviderKey(provider);

  const prompt = [firstArg, ...restArgs].filter(Boolean).join(" ").trim() || defaultPrompt;

  if (!(await fs.stat(docsRoot).catch(() => null))) {
    throw new Error("docs/pi-official not found. The local Pi docs mirror is required.");
  }

  console.error(`[pi-demo] provider=${provider} model=${modelId}`);
  console.error(`[pi-demo] docsRoot=${path.relative(repoRoot, docsRoot)}`);
  console.error(`[pi-demo] prompt=${prompt}`);
  console.error("");

  const agent = new Agent({
    initialState: {
      systemPrompt: [
        "You answer questions about the Pi framework using the local docs mirror.",
        "Prefer searching docs first, then read the most relevant files before answering.",
        "Answer in the same language as the user unless asked otherwise.",
        "Do not invent APIs or package behavior that you did not verify from the docs.",
      ].join(" "),
      model: getModel(provider as never, modelId as never),
      tools: [listDocsTool, readDocTool, searchDocsTool],
    },
  });

  agent.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      console.error(`[tool:start] ${event.toolName} ${JSON.stringify(event.args)}`);
    }
    if (event.type === "tool_execution_end") {
      console.error(`[tool:end] ${event.toolName} error=${event.isError}`);
    }
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  await agent.prompt(prompt);
  process.stdout.write("\n");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[pi-demo] ${message}`);
  process.exitCode = 1;
});
