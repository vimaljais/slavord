import assert from "node:assert/strict";
import test from "node:test";
import { MagpieTtsClient, selectSpeechStyle } from "../src/tts/magpie-client.ts";

test("streams Magpie PCM as Discord-ready audio", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const rawPcm = Buffer.alloc(4);
  rawPcm.writeInt16LE(1_000, 0);
  rawPcm.writeInt16LE(2_000, 2);
  const client = new MagpieTtsClient({
    baseUrl: "https://magpie.test/",
    apiKey: "test-key",
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(rawPcm.subarray(0, 3));
          controller.enqueue(rawPcm.subarray(3));
          controller.close();
        },
      }));
    },
  });

  const stream = await client.synthesizeDiscordPcm("Wonderful news!", "en");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);

  assert.equal(requestUrl, "https://magpie.test/v1/audio/synthesize_online");
  assert.equal(new Headers(requestInit?.headers).get("authorization"), "Bearer test-key");
  assert.ok(requestInit?.body instanceof FormData);
  assert.equal(requestInit.body.get("language"), "en-US");
  assert.equal(requestInit.body.get("voice"), "Magpie-Multilingual.EN-US.Aria.Happy");
  assert.equal(requestInit.body.get("sample_rate_hz"), "22050");
  assert.ok(Buffer.concat(chunks).length > rawPcm.length);
});

test("selects conservative Magpie speech styles", () => {
  assert.equal(selectSpeechStyle("The result is forty two."), "Neutral");
  assert.equal(selectSpeechStyle("Please be careful with that."), "Calm");
  assert.equal(selectSpeechStyle("बहुत बढ़िया, यह हो गया।"), "Happy");
});