import assert from "node:assert/strict";
import test from "node:test";
import { TranscriptionClient } from "../src/transcription/client.ts";

test("sends WAV audio with session and Discord user headers", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const client = new TranscriptionClient({
    baseUrl: "http://ai-runtime.test/",
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return Response.json({
        text: "Mac calculate six times seven",
        language: "en",
        confidence: 0.94,
        durationMs: 1_200,
      });
    },
  });

  const result = await client.transcribe({
    wav: Buffer.from("wav"),
    sessionId: "session-1",
    userId: "user-1",
    turnId: "turn-1",
  });
  assert.equal(requestUrl, "http://ai-runtime.test/v1/transcriptions");
  const headers = new Headers(requestInit?.headers);
  assert.equal(headers.get("Content-Type"), "audio/wav");
  assert.equal(headers.get("X-Session-ID"), "session-1");
  assert.equal(headers.get("X-Discord-User-ID"), "user-1");
  assert.equal(headers.get("X-Turn-ID"), "turn-1");
  assert.equal(result.confidence, 0.94);
});

test("rejects malformed transcription responses", async () => {
  const client = new TranscriptionClient({
    fetch: async () => Response.json({ text: "missing fields" }),
  });
  await assert.rejects(
    () => client.transcribe({ wav: Buffer.from("wav"), sessionId: "s", userId: "u" }),
    /invalid response/,
  );
});

test("requests CPU voice activation before full transcription", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const client = new TranscriptionClient({
    baseUrl: "http://ai-runtime.test/",
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return Response.json({
        speechDetected: true,
        wakeWordDetected: true,
        confidence: 0.88,
        durationMs: 900,
      });
    },
  });

  const result = await client.detectActivation({
    wav: Buffer.from("wav"),
    sessionId: "session-1",
    userId: "user-1",
    turnId: "turn-2",
    requireWakeWord: true,
  });

  assert.equal(requestUrl, "http://ai-runtime.test/v1/voice-activation");
  const headers = new Headers(requestInit?.headers);
  assert.equal(headers.get("X-Wake-Word-Required"), "true");
  assert.equal(headers.get("X-Turn-ID"), "turn-2");
  assert.equal(result.wakeWordDetected, true);
});

test("accepts a reusable transcript from voice activation", async () => {
  const client = new TranscriptionClient({
    baseUrl: "http://stt.test",
    fetch: async () => Response.json({
      speechDetected: true,
      wakeWordDetected: true,
      confidence: 0.91,
      durationMs: 2_400,
      text: "Mac, what time is it?",
      language: "en",
    }),
  });

  const result = await client.detectActivation({
    wav: Buffer.from("wav"),
    sessionId: "session",
    userId: "user",
    requireWakeWord: true,
  });

  assert.equal(result.text, "Mac, what time is it?");
  assert.equal(result.language, "en");
});

test("rejects malformed voice activation responses", async () => {
  const client = new TranscriptionClient({
    fetch: async () => Response.json({ speechDetected: true }),
  });
  await assert.rejects(
    () => client.detectActivation({
      wav: Buffer.from("wav"),
      sessionId: "s",
      userId: "u",
      requireWakeWord: false,
    }),
    /invalid response/,
  );
});

test("reports a ready transcription runtime", async () => {
  const client = new TranscriptionClient({
    fetch: async () => Response.json({
      status: "ready",
      model: "openai/whisper-small.en",
      gpu: "AMD Radeon RX 9070 XT",
    }),
  });
  assert.deepEqual(await client.health(), {
    ok: true,
    model: "openai/whisper-small.en",
    gpu: "AMD Radeon RX 9070 XT",
  });
});

test("aborts transcription when the caller cancels", async () => {
  const controller = new AbortController();
  const client = new TranscriptionClient({
    baseUrl: "http://stt.test",
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    }),
  });
  const pending = client.transcribe({
    wav: Buffer.from("wav"),
    sessionId: "session",
    userId: "user",
    signal: controller.signal,
  });

  controller.abort();

  await assert.rejects(pending, /aborted/i);
});