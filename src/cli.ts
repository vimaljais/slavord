import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { ConversationAgent } from "./agent/conversation-agent.ts";
import { NvidiaNimClient } from "./llm/nvidia-nim-client.ts";
import { OrchestratorClient, type ExecuteCodeLanguage } from "./orchestrator/client.ts";
import { TavilySearchClient } from "./search/tavily-client.ts";

try {
  loadEnvFile();
} catch (error) {
  if (!isMissingEnvFile(error)) {
    throw error;
  }
}

const arguments_ = parseArguments(process.argv.slice(2));
const maxCodeBytes = readPositiveInteger(process.env.MAX_CODE_BYTES);
const client = new OrchestratorClient({
  ...(process.env.ORCHESTRATOR_BASE_URL
    ? { baseUrl: process.env.ORCHESTRATOR_BASE_URL }
    : {}),
  ...(process.env.ORCHESTRATOR_API_TOKEN
    ? { apiToken: process.env.ORCHESTRATOR_API_TOKEN }
    : {}),
  ...(maxCodeBytes === undefined ? {} : { maxCodeBytes }),
});

if (arguments_.command === "health") {
  const health = await client.health();
  console.log(JSON.stringify(health, null, 2));
  process.exitCode = health.ok ? 0 : 1;
} else if (arguments_.command === "execute") {
  const code = arguments_.file
    ? await readFile(arguments_.file, "utf8")
    : arguments_.code;
  if (!code) {
    fail("Provide source with --code <source> or --file <path>.");
  }

  const outcome = await client.execute({
    language: arguments_.language,
    code,
    ...(arguments_.timeoutMs === undefined
      ? {}
      : { timeoutMs: arguments_.timeoutMs }),
  });
  console.log(JSON.stringify(outcome, null, 2));
  process.exitCode = outcome.kind === "success" ? 0 : 1;
} else {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) {
    fail("Set NVIDIA_API_KEY before using the chat command.");
  }
  const nim = new NvidiaNimClient({
    apiKey,
    ...(process.env.NVIDIA_NIM_BASE_URL
      ? { baseUrl: process.env.NVIDIA_NIM_BASE_URL }
      : {}),
    ...(process.env.NVIDIA_NIM_MODEL
      ? { model: process.env.NVIDIA_NIM_MODEL }
      : {}),
  });
  const webSearch = process.env.TAVILY_API_KEY
    ? new TavilySearchClient({ apiKey: process.env.TAVILY_API_KEY })
    : undefined;
  const result = await new ConversationAgent(nim, client, webSearch).run(arguments_.prompt);
  for (const execution of result.executions) {
    console.log(`\nGenerated ${execution.language} code:\n${execution.code}`);
    console.log(`\nSandbox result:\n${JSON.stringify(execution.outcome, null, 2)}`);
  }
  console.log(`\nAgent response:\n${result.text}`);
}

type Arguments =
  | { command: "health" }
  | { command: "chat"; prompt: string }
  | {
      command: "execute";
      language: ExecuteCodeLanguage;
      code?: string;
      file?: string;
      timeoutMs?: number;
    };

function parseArguments(values: string[]): Arguments {
  if (values[0] === "health") {
    return { command: "health" };
  }
  if (values[0] === "chat") {
    if (values[1] !== "--prompt" || !values[2] || values.length !== 3) {
      fail("Usage: npm run cli -- chat --prompt <text>");
    }
    return { command: "chat", prompt: values[2] };
  }
  if (values[0] !== "execute") {
    fail("Usage: npm run cli -- health | chat --prompt <text> | execute --language <language> (--code <source> | --file <path>) [--timeout <ms>]");
  }

  const options = new Map<string, string>();
  for (let index = 1; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!name?.startsWith("--") || value === undefined) {
      fail(`Invalid argument near ${name ?? "end of command"}.`);
    }
    options.set(name.slice(2), value);
  }

  const language = options.get("language") as ExecuteCodeLanguage | undefined;
  if (!language) {
    fail("Provide --language <python|javascript|typescript|bash>.");
  }

  const timeout = options.get("timeout");
  return {
    command: "execute",
    language,
    ...(options.has("code") ? { code: options.get("code")! } : {}),
    ...(options.has("file") ? { file: options.get("file")! } : {}),
    ...(timeout === undefined ? {} : { timeoutMs: Number(timeout) }),
  };
}

function readPositiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function isMissingEnvFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}