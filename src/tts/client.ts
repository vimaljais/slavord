import { wavPcm16MonoToPcm48Stereo } from "../voice/audio.ts";

export type TextToSpeechClientOptions = {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
};

const DEFAULT_BASE_URL = "http://127.0.0.1:8100";

export type SpeechLanguage = "en" | "hi";

export type SpeechSynthesizer = {
  readonly provider: string;
  synthesizeDiscordPcm(
    text: string,
    language: SpeechLanguage,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<Buffer>>;
};

export function selectSpeechLanguage(text: string, inputLanguage?: string): SpeechLanguage {
  if (inputLanguage?.toLowerCase().startsWith("en")) {
    return "en";
  }
  if (inputLanguage?.toLowerCase().startsWith("hi")) {
    return "hi";
  }
  if (/[\u0900-\u097f]/u.test(text)) {
    return "hi";
  }
  return "en";
}

export class TextToSpeechClient {
  readonly provider = "kokoro";
  readonly #baseUrl: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;

  constructor(options: TextToSpeechClientOptions = {}) {
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
  }

  async synthesize(
    text: string,
    language?: "en" | "hi",
    signal?: AbortSignal,
  ): Promise<Buffer> {
    if (!text.trim()) {
      throw new Error("Speech text must not be empty.");
    }
    const response = await this.#fetch(`${this.#baseUrl}/v1/speech`, {
      method: "POST",
      headers: {
        Accept: "audio/wav",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text, ...(language ? { language } : {}) }),
      signal: requestSignal(signal, this.#timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Speech synthesis failed with HTTP ${response.status}.`);
    }
    const wav = Buffer.from(await response.arrayBuffer());
    if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF") {
      throw new Error("Speech service returned invalid WAV audio.");
    }
    return wav;
  }

  async synthesizeDiscordPcm(
    text: string,
    language: SpeechLanguage,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<Buffer>> {
    const pcm = wavPcm16MonoToPcm48Stereo(await this.synthesize(text, language, signal));
    return (async function* () {
      yield pcm;
    })();
  }
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}