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
const MAX_SPOKEN_CHARACTERS = 260;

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

const SYSTEM_PROMPT = `You are Mac, a friendly general-purpose conversational voice assistant.
Answer in the same language as the user: use natural Devanagari Hindi for Hindi or Hinglish requests, and English for English requests. Answer general knowledge, explanations, advice, brainstorming, and casual conversation directly from your knowledge. You are not a coding-only bot, and you must never say that you need to execute code to answer an ordinary question. When the execute_code tool is available, use it only because the user explicitly asked to run, execute, calculate, test, or demonstrate code. Never use it merely to answer a general question or describe your capabilities. Never claim code ran unless a tool result says kind is success, code_failure, or timeout. Distinguish code failures from sandbox infrastructure failures. Do not produce code intended to escape the sandbox or attack systems. Your final response is spoken aloud. Answer directly in at most two brief sentences and about 35 words. For broad questions, give only the key point and offer to explain one part further. Use natural conversational language and plain punctuation. Never use Markdown, code fences, bullet points, raw URLs, or long code and data listings. Preserve exact requested results.`;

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
    const tools = shouldOfferExecution(prompt) ? [EXECUTE_CODE_TOOL] : undefined;

    for (let toolRound = 0; toolRound <= 2; toolRound += 1) {
      const assistant = await this.nim.complete(messages, tools);
      messages.push(assistant);
      const toolCalls = assistant.tool_calls ?? [];
      if (toolCalls.length === 0) {
        if (!assistant.content) {
          throw new Error("NVIDIA NIM returned neither text nor a tool call.");
        }
        return { text: formatSpokenResponse(assistant.content), executions };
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

export function shouldOfferExecution(prompt: string): boolean {
  return /\b(?:calculate|compute|evaluate)\b/i.test(prompt) ||
    /(?:गणना|हिसाब|कैलकुलेट|चलाओ|कोड चलाओ)/.test(prompt) ||
    /\b(?:run|execute|test)\b[^.!?]*\b(?:this|it|code|script|program|function|snippet|python|javascript|typescript|golang|go|bash)\b/i
      .test(prompt) ||
    /\buse\s+(?:python|javascript|typescript|golang|go|bash)\s+to\b/i.test(prompt);
}

export function formatSpokenResponse(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
    .replace(/^[\s>*#-]+/gm, "")
    .replace(/[*_`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const sentences = plain.match(/[^.!?।]+(?:[.!?।]+|$)/g) ?? [];
  let spoken = sentences.slice(0, 2).map((sentence) => sentence.trim()).join(" ");
  if (!spoken) {
    throw new Error("NVIDIA NIM returned no speakable response.");
  }
  if (spoken.length <= MAX_SPOKEN_CHARACTERS) {
    return spoken;
  }
  const boundary = spoken.lastIndexOf(" ", MAX_SPOKEN_CHARACTERS - 3);
  spoken = spoken.slice(0, boundary > 0 ? boundary : MAX_SPOKEN_CHARACTERS - 3).trimEnd();
  return `${spoken}...`;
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