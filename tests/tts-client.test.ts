import assert from "node:assert/strict";
import test from "node:test";
import { selectSpeechLanguage, TextToSpeechClient } from "../src/tts/client.ts";

test("requests WAV speech from the local runtime", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const wav = Buffer.alloc(44);
  wav.write("RIFF", 0);
  const client = new TextToSpeechClient({
    baseUrl: "http://tts.test/",
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(wav, { headers: { "Content-Type": "audio/wav" } });
    },
  });

  assert.deepEqual(await client.synthesize("The answer is forty two.", "en"), wav);
  assert.equal(requestUrl, "http://tts.test/v1/speech");
  assert.equal(requestInit?.method, "POST");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), {
    text: "The answer is forty two.",
    language: "en",
  });
});

test("rejects invalid speech audio", async () => {
  const client = new TextToSpeechClient({
    fetch: async () => new Response("not audio"),
  });
  await assert.rejects(() => client.synthesize("Hello"), /invalid WAV/);
});

test("selects speech language from the response script", () => {
  assert.equal(selectSpeechLanguage("Hello there"), "en");
  assert.equal(selectSpeechLanguage("नमस्ते"), "hi");
  assert.equal(selectSpeechLanguage("Namaste"), "en");
  assert.equal(selectSpeechLanguage("Aap bilkul sahi hain.", "hi"), "hi");
  assert.equal(selectSpeechLanguage("The answer is forty two.", "en"), "en");
  assert.equal(selectSpeechLanguage("गलत भाषा", "en"), "en");
});

test("aborts speech synthesis when the caller cancels", async () => {
  const controller = new AbortController();
  const client = new TextToSpeechClient({
    baseUrl: "http://tts.test",
    fetch: async (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    }),
  });
  const pending = client.synthesize("Hello", "en", controller.signal);

  controller.abort();

  await assert.rejects(pending, /aborted/i);
});