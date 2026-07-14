import type { SpeechLanguage, SpeechSynthesizer } from "./client.ts";
import { pcm16MonoToPcm48Stereo } from "../voice/audio.ts";

export type MagpieTtsClientOptions = {
  baseUrl: string;
  apiKey?: string;
  englishVoice?: string;
  hindiVoice?: string;
  fetch?: typeof globalThis.fetch;
  sampleRateHz?: number;
  timeoutMs?: number;
};

type SpeechStyle = "Neutral" | "Calm" | "Happy";

export class MagpieTtsClient implements SpeechSynthesizer {
  readonly provider = "magpie";
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #englishVoice: string;
  readonly #hindiVoice: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #sampleRateHz: number;
  readonly #timeoutMs: number;

  constructor(options: MagpieTtsClientOptions) {
    if (!options.baseUrl.trim()) {
      throw new Error("Magpie TTS base URL must not be empty.");
    }
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#apiKey = options.apiKey;
    this.#englishVoice = options.englishVoice ?? "Magpie-Multilingual.EN-US.Aria";
    this.#hindiVoice = options.hindiVoice ?? "Magpie-Multilingual.HI-IN.Sofia";
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#sampleRateHz = options.sampleRateHz ?? 22_050;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
  }

  async synthesizeDiscordPcm(
    text: string,
    language: SpeechLanguage,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<Buffer>> {
    if (!text.trim()) {
      throw new Error("Speech text must not be empty.");
    }
    const form = new FormData();
    form.set("language", language === "hi" ? "hi-IN" : "en-US");
    form.set("text", text);
    form.set("voice", withStyle(
      language === "hi" ? this.#hindiVoice : this.#englishVoice,
      selectSpeechStyle(text),
    ));
    form.set("sample_rate_hz", String(this.#sampleRateHz));

    const response = await this.#fetch(`${this.#baseUrl}/v1/audio/synthesize_online`, {
      method: "POST",
      ...(this.#apiKey ? { headers: { Authorization: `Bearer ${this.#apiKey}` } } : {}),
      body: form,
      signal: requestSignal(signal, this.#timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`Magpie speech synthesis failed with HTTP ${response.status}.`);
    }
    if (!response.body) {
      throw new Error("Magpie speech synthesis returned no audio stream.");
    }
    return convertPcmStream(response.body, this.#sampleRateHz);
  }
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function selectSpeechStyle(text: string): SpeechStyle {
  if (/(?:great|wonderful|congratulations|happy|glad|बहुत बढ़िया|बधाई|खुश)/i.test(text)) {
    return "Happy";
  }
  if (/(?:sorry|unfortunately|careful|gently|शांत|माफ़|दुर्भाग्य)/i.test(text)) {
    return "Calm";
  }
  return "Neutral";
}

function withStyle(voice: string, style: SpeechStyle): string {
  return voice.replace(/\.(?:Neutral|Calm|Happy)$/i, "") + `.${style}`;
}

async function* convertPcmStream(
  stream: ReadableStream<Uint8Array>,
  sampleRateHz: number,
): AsyncGenerator<Buffer> {
  const reader = stream.getReader();
  let pending = Buffer.alloc(0);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const received = pending.length > 0
        ? Buffer.concat([pending, Buffer.from(value)])
        : Buffer.from(value);
      const completeBytes = received.length - (received.length % 2);
      pending = Buffer.from(received.subarray(completeBytes));
      if (completeBytes > 0) {
        yield pcm16MonoToPcm48Stereo(received.subarray(0, completeBytes), sampleRateHz);
      }
    }
    if (pending.length > 0) {
      throw new Error("Magpie speech synthesis returned truncated PCM audio.");
    }
  } finally {
    reader.releaseLock();
  }
}