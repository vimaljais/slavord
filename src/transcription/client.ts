export type TranscriptionResult = {
  text: string;
  language: string;
  confidence: number;
  durationMs: number;
};

export type VoiceActivationResult = {
  speechDetected: boolean;
  wakeWordDetected: boolean;
  confidence: number;
  durationMs: number;
  text?: string;
  language?: string;
};

export type TranscriptionClientOptions = {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
};

const DEFAULT_BASE_URL = "http://127.0.0.1:8100";

export class TranscriptionClient {
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;

  constructor(options: TranscriptionClientOptions = {}) {
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 45_000;
  }

  async health(): Promise<{ ok: true; model: string; gpu: string } | { ok: false; message: string }> {
    try {
      const response = await this.#fetch(`${this.#baseUrl}/health`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) {
        return { ok: false, message: `HTTP ${response.status}` };
      }
      const value = await response.json();
      if (
        typeof value !== "object" || value === null ||
        !("status" in value) || value.status !== "ready" ||
        !("model" in value) || typeof value.model !== "string" ||
        !("gpu" in value) || typeof value.gpu !== "string"
      ) {
        return { ok: false, message: "not ready" };
      }
      return { ok: true, model: value.model, gpu: value.gpu };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "unavailable" };
    }
  }

  async transcribe(input: {
    wav: Buffer;
    sessionId: string;
    userId: string;
    turnId?: string;
    signal?: AbortSignal;
  }): Promise<TranscriptionResult> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/transcriptions`, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "X-Session-ID": input.sessionId,
        "X-Discord-User-ID": input.userId,
        ...(input.turnId ? { "X-Turn-ID": input.turnId } : {}),
      },
      body: new Uint8Array(input.wav),
      signal: requestSignal(input.signal, this.#timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Transcription request failed with HTTP ${response.status}.`);
    }
    return parseTranscription(await response.json());
  }

  async detectActivation(input: {
    wav: Buffer;
    sessionId: string;
    userId: string;
    requireWakeWord: boolean;
    turnId?: string;
    signal?: AbortSignal;
  }): Promise<VoiceActivationResult> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/voice-activation`, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        "X-Session-ID": input.sessionId,
        "X-Discord-User-ID": input.userId,
        "X-Wake-Word-Required": String(input.requireWakeWord),
        ...(input.turnId ? { "X-Turn-ID": input.turnId } : {}),
      },
      body: new Uint8Array(input.wav),
      signal: requestSignal(input.signal, this.#timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Voice activation request failed with HTTP ${response.status}.`);
    }
    return parseVoiceActivation(await response.json());
  }
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function parseTranscription(value: unknown): TranscriptionResult {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    !("language" in value) ||
    typeof value.language !== "string" ||
    !("confidence" in value) ||
    typeof value.confidence !== "number" ||
    !("durationMs" in value) ||
    typeof value.durationMs !== "number"
  ) {
    throw new Error("Transcription service returned an invalid response.");
  }
  return {
    text: value.text,
    language: value.language,
    confidence: value.confidence,
    durationMs: value.durationMs,
  };
}

function parseVoiceActivation(value: unknown): VoiceActivationResult {
  if (
    typeof value !== "object" ||
    value === null ||
    !("speechDetected" in value) ||
    typeof value.speechDetected !== "boolean" ||
    !("wakeWordDetected" in value) ||
    typeof value.wakeWordDetected !== "boolean" ||
    !("confidence" in value) ||
    typeof value.confidence !== "number" ||
    !("durationMs" in value) ||
    typeof value.durationMs !== "number"
  ) {
    throw new Error("Voice activation service returned an invalid response.");
  }
  const text = "text" in value ? value.text : undefined;
  const language = "language" in value ? value.language : undefined;
  if ((text !== undefined && text !== null && typeof text !== "string") ||
      (language !== undefined && language !== null && typeof language !== "string") ||
      (typeof text === "string") !== (typeof language === "string")) {
    throw new Error("Voice activation service returned an invalid transcript.");
  }
  return {
    speechDetected: value.speechDetected,
    wakeWordDetected: value.wakeWordDetected,
    confidence: value.confidence,
    durationMs: value.durationMs,
    ...(typeof text === "string" && typeof language === "string" ? { text, language } : {}),
  };
}