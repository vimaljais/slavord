import type { ChatMessage } from "../llm/nvidia-nim-client.ts";

export type ConversationMemoryOptions = {
  maxTurns?: number;
  maxCharacters?: number;
};

type ConversationTurn = {
  user: string;
  assistant: string;
};

const DEFAULT_MAX_TURNS = 20;
const DEFAULT_MAX_CHARACTERS = 12_000;

export class ConversationMemoryStore {
  readonly #conversations = new Map<string, ConversationTurn[]>();
  readonly #revisions = new Map<string, number>();
  readonly #maxTurns: number;
  readonly #maxCharacters: number;

  constructor(options: ConversationMemoryOptions = {}) {
    this.#maxTurns = positiveInteger(options.maxTurns ?? DEFAULT_MAX_TURNS, "maxTurns");
    this.#maxCharacters = positiveInteger(
      options.maxCharacters ?? DEFAULT_MAX_CHARACTERS,
      "maxCharacters",
    );
  }

  history(key: string): ChatMessage[] {
    return (this.#conversations.get(key) ?? []).flatMap((turn) => [
      { role: "user" as const, content: turn.user },
      { role: "assistant" as const, content: turn.assistant },
    ]);
  }

  append(
    key: string,
    user: string,
    assistant: string,
    expectedRevision = this.revision(key),
  ): boolean {
    if (this.revision(key) !== expectedRevision) {
      return false;
    }
    const turns = [...(this.#conversations.get(key) ?? []), { user, assistant }];
    let characters = turns.reduce(
      (total, turn) => total + turn.user.length + turn.assistant.length,
      0,
    );
    while (turns.length > this.#maxTurns ||
      (characters > this.#maxCharacters && turns.length > 1)) {
      const removed = turns.shift()!;
      characters -= removed.user.length + removed.assistant.length;
    }
    this.#conversations.set(key, turns);
    return true;
  }

  clear(key: string): boolean {
    const cleared = this.#conversations.delete(key);
    this.#revisions.set(key, this.revision(key) + 1);
    return cleared;
  }

  turnCount(key: string): number {
    return this.#conversations.get(key)?.length ?? 0;
  }

  revision(key: string): number {
    return this.#revisions.get(key) ?? 0;
  }
}

export function conversationKey(guildId: string | null, channelId: string): string {
  return `${guildId ?? "dm"}:${channelId}`;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}