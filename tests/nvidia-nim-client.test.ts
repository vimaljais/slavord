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
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Hello." } }],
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
    finishReason: "stop",
  });
  assert.equal(requestedUrl, "https://integrate.api.nvidia.com/v1/chat/completions");
  assert.equal(new Headers(requestedInit?.headers).get("Authorization"), "Bearer test-key");

  const body = JSON.parse(String(requestedInit?.body)) as Record<string, unknown>;
  assert.equal(body.model, "meta/llama-3.1-8b-instruct");
  assert.equal(body.max_tokens, 768);
  assert.equal(body.temperature, 0.2);
  assert.equal(body.top_p, 0.7);
  assert.equal(body.stream, false);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
  assert.deepEqual(body.tools, tools);
  assert.equal(body.tool_choice, "auto");
});

test("forces a specific NIM tool when requested", async () => {
  let body: Record<string, unknown> = {};
  const client = new NvidiaNimClient({
    apiKey: "test-key",
    fetch: async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ choices: [{ message: { role: "assistant", content: "" } }] });
    },
  });
  const tools: ChatTool[] = [{
    type: "function",
    function: { name: "web_search", description: "Search", parameters: { type: "object" } },
  }];
  await client.complete(
    [{ role: "user", content: "latest news" }],
    tools,
    { type: "function", function: { name: "web_search" } },
  );
  assert.deepEqual(body.tool_choice, {
    type: "function",
    function: { name: "web_search" },
  });
});

test("does not allow a NIM client without an API key", () => {
  assert.throws(() => new NvidiaNimClient({ apiKey: "" }), /NVIDIA_API_KEY is required/);
});

test("normalizes omitted content in a tool-call response", async () => {
  const client = new NvidiaNimClient({
    apiKey: "test-key",
    fetch: async () => Response.json({
      choices: [{
        message: {
          role: "assistant",
          tool_calls: [{
            id: "call-1",
            type: "function",
            function: { name: "execute_code", arguments: "{}" },
          }],
        },
      }],
    }),
  });
  const response = await client.complete([{ role: "user", content: "calculate" }]);
  assert.equal(response.content, null);
  assert.equal(response.tool_calls?.[0]?.function.name, "execute_code");
});

test("forwards caller cancellation to the NIM request", async () => {
  const controller = new AbortController();
  let requestSignal: AbortSignal | null | undefined;
  const client = new NvidiaNimClient({
    apiKey: "test-key",
    fetch: async (_input, init) => {
      requestSignal = init?.signal;
      return Response.json({ choices: [{ message: { role: "assistant", content: "Hello." } }] });
    },
  });

  await client.complete([{ role: "user", content: "Hello" }], undefined, "auto", controller.signal);

  assert.equal(requestSignal, controller.signal);
});