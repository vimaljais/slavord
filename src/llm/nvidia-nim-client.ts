export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ChatToolChoice = "auto" | {
  type: "function";
  function: { name: string };
};

export type AssistantCompletion = Extract<ChatMessage, { role: "assistant" }> & {
  finishReason?: string;
};

export type NvidiaNimClientOptions = {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
};

const DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1";
const DEFAULT_MODEL = "meta/llama-3.1-8b-instruct";

export class NvidiaNimClient {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: NvidiaNimClientOptions) {
    if (!options.apiKey) {
      throw new Error("NVIDIA_API_KEY is required.");
    }
    this.#apiKey = options.apiKey;
    this.#model = options.model ?? DEFAULT_MODEL;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async complete(
    messages: ChatMessage[],
    tools?: ChatTool[],
    toolChoice: ChatToolChoice = "auto",
    signal?: AbortSignal,
  ): Promise<AssistantCompletion> {
    const response = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.#apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.#model,
        messages,
        max_tokens: 768,
        temperature: 0.2,
        top_p: 0.7,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
        ...(tools ? { tools, tool_choice: toolChoice } : {}),
      }),
      ...(signal ? { signal } : {}),
    });

    if (!response.ok) {
      throw new Error(`NVIDIA NIM request failed with HTTP ${response.status}: ${await readResponseMessage(response)}`);
    }

    const payload = await response.json();
    if (!isRecord(payload) || !Array.isArray(payload.choices)) {
      throw new Error("NVIDIA NIM returned an invalid completion response.");
    }
    const choice = payload.choices[0];
    if (!isRecord(choice) || !isRecord(choice.message)) {
      throw new Error("NVIDIA NIM returned no assistant message.");
    }
    const finishReason = typeof choice.finish_reason === "string"
      ? choice.finish_reason
      : undefined;
    return {
      ...parseAssistantMessage(choice.message),
      ...(finishReason === undefined ? {} : { finishReason }),
    };
  }
}

function parseAssistantMessage(value: Record<string, unknown>): AssistantCompletion {
  const content = value.content ?? null;
  if (content !== null && typeof content !== "string") {
    throw new Error("NVIDIA NIM returned invalid assistant content.");
  }

  const toolCalls = value.tool_calls;
  if (toolCalls !== undefined && !Array.isArray(toolCalls)) {
    throw new Error("NVIDIA NIM returned invalid tool calls.");
  }

  return {
    role: "assistant",
    content,
    ...(toolCalls === undefined ? {} : { tool_calls: toolCalls.map(parseToolCall) }),
  };
}

function parseToolCall(value: unknown): ToolCall {
  if (!isRecord(value) || typeof value.id !== "string" || !isRecord(value.function)) {
    throw new Error("NVIDIA NIM returned an invalid tool call.");
  }
  if (typeof value.function.name !== "string" || typeof value.function.arguments !== "string") {
    throw new Error("NVIDIA NIM returned invalid tool arguments.");
  }
  return {
    id: value.id,
    type: "function",
    function: { name: value.function.name, arguments: value.function.arguments },
  };
}

async function readResponseMessage(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const payload = JSON.parse(text) as { detail?: unknown; message?: unknown };
    if (typeof payload.detail === "string") return payload.detail;
    if (typeof payload.message === "string") return payload.message;
  } catch {
    // Return the bounded plain-text response below.
  }
  return text.slice(0, 500) || response.statusText;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}