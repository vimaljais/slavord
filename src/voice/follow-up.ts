export class VoiceFollowUpTracker {
  readonly #expiresAt = new Map<string, number>();

  constructor(
    private readonly durationMs: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(durationMs) || durationMs <= 0) {
      throw new Error("Voice follow-up duration must be a positive integer.");
    }
  }

  isActive(guildId: string, userId: string): boolean {
    const key = followUpKey(guildId, userId);
    const expiry = this.#expiresAt.get(key);
    if (expiry === undefined) {
      return false;
    }
    if (expiry <= this.now()) {
      this.#expiresAt.delete(key);
      return false;
    }
    return true;
  }

  activate(guildId: string, userId: string): void {
    this.#expiresAt.set(followUpKey(guildId, userId), this.now() + this.durationMs);
  }

  clear(guildId: string, userId: string): void {
    this.#expiresAt.delete(followUpKey(guildId, userId));
  }

  clearGuild(guildId: string): void {
    const prefix = `${guildId}:`;
    for (const key of this.#expiresAt.keys()) {
      if (key.startsWith(prefix)) {
        this.#expiresAt.delete(key);
      }
    }
  }
}

function followUpKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}