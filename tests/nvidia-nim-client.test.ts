import assert from "node:assert/strict";
import test from "node:test";
import { NvidiaNimClient, type ChatTool } from "../src/llm/nvidia-nim-client.ts";

test("calls the hosted NVIDIA NIM OpenAI-compatible endpoint", async () => {
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;
  const client = new NvidiaNimClient({
    apiKey: "test-key",
    fetch: async (input, init) => {
      requestedUrl = String(input);
      requestedInit = init;
      return Response.json({
        choices: [{ message: { role: "assistant", content: "Hello." } }],
      });
    },
  });
  const tools: ChatTool[] = [{
    type: "function",
    function: { name: "execute_code", description: "Run code", parameters: { type: "object" } },
  }];

  assert.deepEqual(await client.complete([{ role: "user", content: "Hello" }], tools), {
    role: "assistant",
    content: "Hello.",
  });
  assert.equal(requestedUrl, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(new Headers(requestedInit?.headers).get("Authorization"), "Bearer test-key");

  const body = JSON.parse(String(requestedInit?.body)) as Record<string, unknown>;
  assert.equal(body.model, "google/gemma-4-31b-it");
  assert.equal(body.stream, false);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true });
  assert.deepEqual(body.tools, tools);
  assert.equal(body.tool_choice, "auto");
});

test("does not allow a NIM client without an API key", () => {
  assert.throws(() => new NvidiaNimClient({ apiKey: "" }), /NVIDIA_API_KEY is required/);
});