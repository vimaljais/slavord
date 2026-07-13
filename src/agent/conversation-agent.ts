import {
  EXECUTE_CODE_LANGUAGES,
  type ExecuteCodeLanguage,
  type ExecuteCodeOutcome,
  type OrchestratorClient,
} from "../orchestrator/client.ts";
import {
  type ChatMessage,
  type ChatTool,
  type NvidiaNimClient,
  type ToolCall,
} from "../llm/nvidia-nim-client.ts";

const MAX_TOOL_OUTPUT_BYTES = 16 * 1_024;

export type AgentExecution = {
  language: ExecuteCodeLanguage;
  code: string;
  outcome: ExecuteCodeOutcome;
};

export type AgentTurnResult = {
  text: string;
  executions: AgentExecution[];
};

const EXECUTE_CODE_TOOL: ChatTool = {
  type: "function",
  function: {
    name: "execute_code",
    description: "Execute short, self-contained code in an isolated sandbox with no network access.",
    parameters: {
      type: "object",
      properties: {
        language: { type: "string", enum: EXECUTE_CODE_LANGUAGES },
        code: {
          type: "string",
          description: "Complete non-interactive source code that prints its result.",
        },
        timeoutMs: { type: "integer", minimum: 1_000, maximum: 20_000, default: 10_000 },
      },
      required: ["language", "code"],
      additionalProperties: false,
    },
  },
};

const SYSTEM_PROMPT = `You are a concise conversation agent. You have one tool, execute_code.
Use it for requested calculations, demonstrations, and code execution. Never claim code ran unless a tool result says kind is success, code_failure, or timeout. Distinguish code failures from sandbox infrastructure failures. Do not produce code intended to escape the sandbox or attack systems. Keep the final spoken-style summary brief; preserve exact results.`;

export class ConversationAgent {
  constructor(
    private readonly nim: Pick<NvidiaNimClient, "complete">,
    private readonly orchestrator: Pick<OrchestratorClient, "execute">,
  ) {}

  async run(prompt: string): Promise<AgentTurnResult> {
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ];
    const executions: AgentExecution[] = [];

    for (let toolRound = 0; toolRound <= 2; toolRound += 1) {
      const assistant = await this.nim.complete(messages, [EXECUTE_CODE_TOOL]);
      messages.push(assistant);
      const toolCalls = assistant.tool_calls ?? [];
      if (toolCalls.length === 0) {
        if (!assistant.content) {
          throw new Error("NVIDIA NIM returned neither text nor a tool call.");
        }
        return { text: assistant.content, executions };
      }
      if (toolRound === 2) {
        throw new Error("NVIDIA NIM exceeded the two-execution limit for one turn.");
      }
      if (toolCalls.length !== 1) {
        throw new Error("Only one sandbox execution may be requested at a time.");
      }

      const execution = await this.#executeTool(toolCalls[0]!);
      executions.push(execution);
      messages.push({
        role: "tool",
        tool_call_id: toolCalls[0]!.id,
        content: JSON.stringify(toModelToolResult(execution.outcome)),
      });
    }

    throw new Error("Agent turn did not finish.");
  }

  async #executeTool(toolCall: ToolCall): Promise<AgentExecution> {
    if (toolCall.function.name !== "execute_code") {
      throw new Error(`NVIDIA NIM requested an unknown tool: ${toolCall.function.name}`);
    }

    const arguments_ = parseExecuteArguments(toolCall.function.arguments);
    const outcome = await this.orchestrator.execute(arguments_);
    return { language: arguments_.language, code: arguments_.code, outcome };
  }
}

function toModelToolResult(outcome: ExecuteCodeOutcome): ExecuteCodeOutcome {
  if (!("stdout" in outcome)) {
    return outcome;
  }
  return {
    ...outcome,
    stdout: truncateUtf8(outcome.stdout, MAX_TOOL_OUTPUT_BYTES),
    stderr: truncateUtf8(outcome.stderr, MAX_TOOL_OUTPUT_BYTES),
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length <= maxBytes) {
    return value;
  }
  return `${bytes.subarray(0, maxBytes).toString("utf8")}\n[output truncated]`;
}

function parseExecuteArguments(json: string): {
  language: ExecuteCodeLanguage;
  code: string;
  timeoutMs?: number;
} {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("NVIDIA NIM returned malformed execute_code arguments.");
  }
  if (!isRecord(value) || typeof value.language !== "string" || typeof value.code !== "string") {
    throw new Error("NVIDIA NIM returned invalid execute_code arguments.");
  }
  if (!EXECUTE_CODE_LANGUAGES.includes(value.language as ExecuteCodeLanguage)) {
    throw new Error(`NVIDIA NIM requested an unsupported language: ${value.language}`);
  }
  if (value.timeoutMs !== undefined && typeof value.timeoutMs !== "number") {
    throw new Error("NVIDIA NIM returned an invalid timeoutMs value.");
  }
  return {
    language: value.language as ExecuteCodeLanguage,
    code: value.code,
    ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}