#!/usr/bin/env node

import "dotenv/config";

import { Agent, type AgentTool } from "@mariozechner/pi-agent-core";
import { Type, getModel } from "@mariozechner/pi-ai";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import * as readline from "node:readline/promises";

type CliOptions = {
  prompt?: string;
  provider: string;
  model: string;
  unsafeBash: boolean;
};

const repoRoot = process.cwd();
const docsRoot = path.resolve(repoRoot, "docs", "pi-official");
const hiddenDirBlocklist = new Set([".git", ".jj", "node_modules", "dist"]);
const writeBlocklist = new Set([".git", ".jj", "node_modules", "dist"]);
const bashBlockPatterns = [
  /\bsudo\b/i,
  /\brm\s+-rf\s+\/(?!\S)/i,
  /\brm\s+-rf\s+~\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-fdx\b/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bmkfs\b/i,
  /\bdd\b/i,
  /:\(\)\s*\{/,
];

const listFilesParams = Type.Object({
  dir: Type.Optional(Type.String({ description: "Directory relative to the repo root. Defaults to '.'." })),
  limit: Type.Optional(Type.Integer({ description: "Maximum entries to return", minimum: 1, maximum: 200 })),
});

const readFileParams = Type.Object({
  filePath: Type.String({ description: "File path relative to the repo root" }),
  startLine: Type.Optional(Type.Integer({ description: "1-based start line", minimum: 1 })),
  endLine: Type.Optional(Type.Integer({ description: "1-based end line", minimum: 1 })),
  maxChars: Type.Optional(Type.Integer({ description: "Maximum characters to return", minimum: 200, maximum: 40000 })),
});

const writeFileParams = Type.Object({
  filePath: Type.String({ description: "File path relative to the repo root" }),
  content: Type.String({ description: "Full file content to write" }),
});

const editFileParams = Type.Object({
  filePath: Type.String({ description: "File path relative to the repo root" }),
  oldText: Type.String({ description: "Exact text to replace" }),
  newText: Type.String({ description: "Replacement text" }),
  replaceAll: Type.Optional(Type.Boolean({ description: "Replace all matches instead of exactly one" })),
});

const bashParams = Type.Object({
  command: Type.String({ description: "Shell command to run from the repo root" }),
  timeoutMs: Type.Optional(Type.Integer({ description: "Timeout in milliseconds", minimum: 100, maximum: 120000 })),
});

const listDocsParams = Type.Object({
  dir: Type.Optional(Type.String({ description: "Directory under docs/pi-official, defaults to '.'" })),
  limit: Type.Optional(Type.Integer({ description: "Maximum number of paths to return", minimum: 1, maximum: 200 })),
});

const readDocParams = Type.Object({
  filePath: Type.String({ description: "Relative file path under docs/pi-official" }),
  maxChars: Type.Optional(Type.Integer({ description: "Maximum characters to return", minimum: 200, maximum: 20000 })),
});

const searchDocsParams = Type.Object({
  query: Type.String({ description: "Case-insensitive search query" }),
  limit: Type.Optional(Type.Integer({ description: "Maximum matches to return", minimum: 1, maximum: 50 })),
});

function printHelp(): void {
  console.log(`Pichat CLI coding agent

Usage:
  npm run cli
  npm run cli -- "实现一个 hello world 脚本"
  npm run cli -- --provider anthropic --model claude-sonnet-4-20250514

Options:
  --provider <name>     Model provider, default: openai
  --model <id>          Model id, default: gpt-4o-mini
  --unsafe-bash         Disable dangerous bash command filter
  -h, --help            Show this help

Interactive commands:
  /help                 Show REPL help
  /reset                Clear conversation history
  /tools                Show available tools
  /pwd                  Show repo root
  /exit                 Exit

Environment:
  OPENAI_API_KEY        Required when provider=openai
  ANTHROPIC_API_KEY     Required when provider=anthropic
  GOOGLE_API_KEY        Required when provider=google
  PI_PROVIDER           Default provider override
  PI_MODEL              Default model override
  PICHAT_ALLOW_UNSAFE_BASH=1   Same as --unsafe-bash
`);
}

function printReplHelp(): void {
  console.log(`Commands:
  /help   show this help
  /reset  clear the current conversation
  /tools  list available tools
  /pwd    show repository root
  /exit   quit

Usage:
  Type a request and press Enter.
  Ctrl+C aborts the current run. Press Ctrl+C again when idle to exit.
`);
}

function isSearchableTextPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return ![
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".ico",
    ".pdf",
    ".wasm",
    ".zip",
    ".gz",
  ].some((ext) => lower.endsWith(ext));
}

function resolveRepoPath(relativePath: string, opts?: { forWrite?: boolean }): string {
  const normalized = relativePath.trim() || ".";
  const resolved = path.resolve(repoRoot, normalized);
  const relativeToRoot = path.relative(repoRoot, resolved);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    throw new Error("Path escapes the repository root");
  }

  const firstSegment = relativeToRoot.split(path.sep)[0];
  if (firstSegment && hiddenDirBlocklist.has(firstSegment) && !opts?.forWrite) {
    throw new Error(`Access to ${firstSegment} is blocked`);
  }
  if (firstSegment && writeBlocklist.has(firstSegment) && opts?.forWrite) {
    throw new Error(`Writing to ${firstSegment} is blocked`);
  }

  return resolved;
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

async function walkRepoFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);
      const relative = path.relative(repoRoot, fullPath);
      const firstSegment = relative.split(path.sep)[0];
      if (firstSegment && hiddenDirBlocklist.has(firstSegment)) {
        return [];
      }
      if (entry.isDirectory()) {
        return walkRepoFiles(fullPath);
      }
      if (entry.isFile()) {
        return [fullPath];
      }
      return [];
    }),
  );
  return nested.flat();
}

function sliceLines(content: string, startLine?: number, endLine?: number): string {
  if (!startLine && !endLine) return content;
  const lines = content.split("\n");
  const start = (startLine ?? 1) - 1;
  const end = endLine ?? lines.length;
  return lines.slice(start, end).join("\n");
}

function createListFilesTool(): AgentTool<typeof listFilesParams, { dir: string; count: number }> {
  return {
    name: "list_files",
    label: "List Files",
    description: "List files and directories under the current repository",
    parameters: listFilesParams,
    async execute(_toolCallId, params) {
      const targetDir = params.dir ?? ".";
      const limit = params.limit ?? 60;
      const resolvedDir = resolveRepoPath(targetDir);
      const entries = await fs.readdir(resolvedDir, { withFileTypes: true });
      const lines = entries
        .filter((entry) => !hiddenDirBlocklist.has(entry.name))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, limit)
        .map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${path.relative(repoRoot, path.join(resolvedDir, entry.name)) || "."}`);

      return {
        content: [{ type: "text", text: lines.join("\n") || "(empty directory)" }],
        details: { dir: targetDir, count: lines.length },
      };
    },
  };
}

function createReadFileTool(): AgentTool<typeof readFileParams, { filePath: string; chars: number }> {
  return {
    name: "read_file",
    label: "Read File",
    description: "Read a text file from the repository",
    parameters: readFileParams,
    async execute(_toolCallId, params) {
      const resolvedPath = resolveRepoPath(params.filePath);
      const stat = await fs.stat(resolvedPath);
      if (!stat.isFile()) {
        throw new Error(`Not a file: ${params.filePath}`);
      }
      const raw = await fs.readFile(resolvedPath, "utf8");
      const lineSlice = sliceLines(raw, params.startLine, params.endLine);
      const maxChars = params.maxChars ?? 12000;
      const truncated = lineSlice.slice(0, maxChars);

      return {
        content: [{ type: "text", text: truncated }],
        details: { filePath: params.filePath, chars: truncated.length },
      };
    },
  };
}

function createWriteFileTool(): AgentTool<typeof writeFileParams, { filePath: string; bytes: number }> {
  return {
    name: "write_file",
    label: "Write File",
    description: "Create or overwrite a file in the repository",
    parameters: writeFileParams,
    async execute(_toolCallId, params) {
      const resolvedPath = resolveRepoPath(params.filePath, { forWrite: true });
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      await fs.writeFile(resolvedPath, params.content, "utf8");
      return {
        content: [{ type: "text", text: `Wrote ${params.filePath}` }],
        details: { filePath: params.filePath, bytes: Buffer.byteLength(params.content, "utf8") },
      };
    },
  };
}

function createEditFileTool(): AgentTool<typeof editFileParams, { filePath: string; replacements: number }> {
  return {
    name: "edit_file",
    label: "Edit File",
    description: "Edit a file by replacing exact text",
    parameters: editFileParams,
    async execute(_toolCallId, params) {
      if (!params.oldText) {
        throw new Error("oldText must not be empty");
      }
      const resolvedPath = resolveRepoPath(params.filePath, { forWrite: true });
      const current = await fs.readFile(resolvedPath, "utf8");
      const matches = current.split(params.oldText).length - 1;
      if (matches === 0) {
        throw new Error(`oldText not found in ${params.filePath}`);
      }
      if (!params.replaceAll && matches > 1) {
        throw new Error(`oldText appears ${matches} times in ${params.filePath}; set replaceAll=true or provide a more specific oldText`);
      }

      const next = params.replaceAll
        ? current.split(params.oldText).join(params.newText)
        : current.replace(params.oldText, params.newText);
      await fs.writeFile(resolvedPath, next, "utf8");

      return {
        content: [{ type: "text", text: `Edited ${params.filePath}` }],
        details: { filePath: params.filePath, replacements: params.replaceAll ? matches : 1 },
      };
    },
  };
}

function createBashTool(unsafeBash: boolean): AgentTool<typeof bashParams, { command: string; exitCode: number | null }> {
  return {
    name: "bash",
    label: "Bash",
    description: "Run a shell command from the repository root",
    parameters: bashParams,
    async execute(_toolCallId, params, signal) {
      const command = params.command.trim();
      if (!command) {
        throw new Error("command must not be empty");
      }
      if (!unsafeBash && bashBlockPatterns.some((pattern) => pattern.test(command))) {
        throw new Error("Command blocked by safety filter. Re-run the CLI with --unsafe-bash if you really want this.");
      }

      const timeoutMs = params.timeoutMs ?? 30000;
      const result = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
        const child = spawn(command, {
          cwd: repoRoot,
          env: process.env,
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let finished = false;
        const abortHandler = () => {
          child.kill("SIGTERM");
          finish({ stdout, stderr, exitCode: null }, new Error("Command aborted"));
        };

        const finish = (value: { stdout: string; stderr: string; exitCode: number | null }, error?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abortHandler);
          if (error) reject(error);
          else resolve(value);
        };

        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          finish({ stdout, stderr, exitCode: null }, new Error(`Command timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        child.stdout.on("data", (chunk: Buffer | string) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer | string) => {
          stderr += chunk.toString();
        });
        child.on("error", (error) => {
          finish({ stdout, stderr, exitCode: null }, error);
        });
        child.on("close", (exitCode) => {
          finish({ stdout, stderr, exitCode });
        });
        signal?.addEventListener("abort", abortHandler, { once: true });
      });

      const text = [`$ ${command}`, result.stdout.trimEnd(), result.stderr.trimEnd()].filter(Boolean).join("\n");
      const truncated = text.length > 20000 ? `${text.slice(0, 20000)}\n...[truncated]` : text;
      return {
        content: [{ type: "text", text: truncated || `(command completed with exit code ${result.exitCode ?? "unknown"})` }],
        details: { command, exitCode: result.exitCode },
      };
    },
  };
}

function createListDocsTool(): AgentTool<typeof listDocsParams, { dir: string; count: number }> {
  return {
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
}

function createReadDocTool(): AgentTool<typeof readDocParams, { filePath: string; chars: number }> {
  return {
    name: "read_doc",
    label: "Read Doc",
    description: "Read a markdown file from the local Pi docs mirror",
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
}

function createSearchDocsTool(): AgentTool<typeof searchDocsParams, { query: string; count: number }> {
  return {
    name: "search_docs",
    label: "Search Docs",
    description: "Search markdown files in the local Pi docs mirror",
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
}

function createSearchFilesTool(): AgentTool<typeof searchDocsParams, { query: string; count: number }> {
  return {
    name: "search_files",
    label: "Search Files",
    description: "Search repository files for a text query",
    parameters: searchDocsParams,
    async execute(_toolCallId, params) {
      const query = params.query.trim().toLowerCase();
      const limit = params.limit ?? 10;
      if (!query) {
        throw new Error("query must not be empty");
      }

      const files = await walkRepoFiles(repoRoot);
      const matches: string[] = [];

      for (const file of files) {
        if (matches.length >= limit) break;
        if (!isSearchableTextPath(file)) continue;
        let content: string;
        try {
          content = await fs.readFile(file, "utf8");
        } catch {
          continue;
        }
        const lower = content.toLowerCase();
        const matchIndex = lower.indexOf(query);
        if (matchIndex === -1) continue;
        const excerptStart = Math.max(0, matchIndex - 100);
        const excerptEnd = Math.min(content.length, matchIndex + query.length + 140);
        const excerpt = content.slice(excerptStart, excerptEnd).replace(/\s+/g, " ").trim();
        matches.push(`${path.relative(repoRoot, file)}\n${excerpt}`);
      }

      return {
        content: [{ type: "text", text: matches.join("\n\n---\n\n") || "No matches found." }],
        details: { query: params.query, count: matches.length },
      };
    },
  };
}

function requireProviderKey(provider: string): void {
  if (provider === "openai" && !process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is required when provider is openai.");
  }
  if (provider === "anthropic" && !process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is required when provider is anthropic.");
  }
  if (provider === "google" && !process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is required when provider is google.");
  }
}

function parseArgs(argv: string[]): CliOptions {
  const args = [...argv];
  const positionals: string[] = [];
  let provider = process.env.PI_PROVIDER ?? "openai";
  let model = process.env.PI_MODEL ?? "gpt-4o-mini";
  let unsafeBash = process.env.PICHAT_ALLOW_UNSAFE_BASH === "1";

  while (args.length > 0) {
    const arg = args.shift();
    if (!arg) break;
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
    if (arg === "--provider") {
      provider = args.shift() ?? provider;
      continue;
    }
    if (arg === "--model") {
      model = args.shift() ?? model;
      continue;
    }
    if (arg === "--unsafe-bash") {
      unsafeBash = true;
      continue;
    }
    positionals.push(arg);
  }

  return {
    prompt: positionals.join(" ").trim() || undefined,
    provider,
    model,
    unsafeBash,
  };
}

function createAgent(options: CliOptions, docsAvailable: boolean): Agent {
  const tools: AgentTool<any>[] = [
    createListFilesTool(),
    createSearchFilesTool(),
    createReadFileTool(),
    createWriteFileTool(),
    createEditFileTool(),
    createBashTool(options.unsafeBash),
  ];

  if (docsAvailable) {
    tools.push(createListDocsTool(), createReadDocTool(), createSearchDocsTool());
  }

  return new Agent({
    initialState: {
      systemPrompt: [
        "You are a practical coding agent running inside a CLI for the current repository.",
        `The repository root is ${repoRoot}.`,
        "Use tools to inspect files before editing them.",
        "Prefer read_file and search_files before write_file or edit_file.",
        "Use edit_file for surgical changes and write_file when creating new files or replacing entire files.",
        "Use bash for builds, tests, formatting, and repository-local commands.",
        "Do not claim you changed files unless a write tool actually succeeded.",
        "Answer in the same language as the user unless asked otherwise.",
        "When asked about Pi itself, use the docs tools to verify details from docs/pi-official.",
      ].join(" "),
      model: getModel(options.provider as never, options.model as never),
      tools,
    },
    toolExecution: "sequential",
  });
}

async function maybeDocsAvailable(): Promise<boolean> {
  try {
    const stat = await fs.stat(docsRoot);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function runSinglePrompt(agent: Agent, prompt: string): Promise<void> {
  let assistantStartedLine = false;
  agent.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      if (assistantStartedLine) {
        process.stdout.write("\n");
        assistantStartedLine = false;
      }
      console.error(`[tool:start] ${event.toolName} ${JSON.stringify(event.args)}`);
    }
    if (event.type === "tool_execution_end") {
      console.error(`[tool:end] ${event.toolName} error=${event.isError}`);
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      assistantStartedLine = true;
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  await agent.prompt(prompt);
  if (assistantStartedLine) {
    process.stdout.write("\n");
  }
}

async function startRepl(agent: Agent, options: CliOptions, docsAvailable: boolean): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  let busy = false;
  let textStarted = false;

  const unsubscribe = agent.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      if (textStarted) {
        process.stdout.write("\n");
        textStarted = false;
      }
      console.error(`[tool:start] ${event.toolName} ${JSON.stringify(event.args)}`);
    }
    if (event.type === "tool_execution_end") {
      console.error(`[tool:end] ${event.toolName} error=${event.isError}`);
    }
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      textStarted = true;
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });

  const onSigint = () => {
    if (busy) {
      console.error("\n[pichat] aborting current run...");
      agent.abort();
      return;
    }
    console.error("\n[pichat] exiting");
    rl.close();
  };
  process.on("SIGINT", onSigint);

  console.log(`Pichat CLI`);
  console.log(`provider=${options.provider} model=${options.model} repo=${repoRoot}`);
  console.log(`Type /help for commands.`);

  try {
    while (true) {
      const line = (await rl.question("\npichat> ")).trim();
      if (!line) continue;

      if (line.startsWith("/")) {
        if (line === "/help") {
          printReplHelp();
          continue;
        }
        if (line === "/tools") {
          const toolNames = ["list_files", "search_files", "read_file", "write_file", "edit_file", "bash"];
          if (docsAvailable) {
            toolNames.push("list_docs", "read_doc", "search_docs");
          }
          console.log(`Tools: ${toolNames.join(", ")}`);
          continue;
        }
        if (line === "/pwd") {
          console.log(repoRoot);
          continue;
        }
        if (line === "/reset") {
          agent.clearMessages();
          console.log("Conversation cleared.");
          continue;
        }
        if (line === "/exit" || line === "/quit") {
          break;
        }
        console.log("Unknown command. Type /help.");
        continue;
      }

      busy = true;
      try {
        await agent.prompt(line);
      } finally {
        busy = false;
        if (textStarted) {
          process.stdout.write("\n");
          textStarted = false;
        }
      }
    }
  } finally {
    unsubscribe();
    process.off("SIGINT", onSigint);
    rl.close();
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  requireProviderKey(options.provider);
  const docsAvailable = await maybeDocsAvailable();
  if (!docsAvailable) {
    console.error("[pichat] docs/pi-official not found; docs tools will be unavailable.");
  }

  const agent = createAgent(options, docsAvailable);

  if (options.prompt) {
    await runSinglePrompt(agent, options.prompt);
    return;
  }

  await startRepl(agent, options, docsAvailable);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[pichat] ${message}`);
  process.exitCode = 1;
});
