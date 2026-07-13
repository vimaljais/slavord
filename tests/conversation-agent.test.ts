import assert from "node:assert/strict";
import test from "node:test";
import { ConversationAgent } from "../src/agent/conversation-agent.ts";
import type { ChatMessage } from "../src/llm/nvidia-nim-client.ts";

test("answers directly without executing code", async () => {
  const agent = new ConversationAgent(
    { complete: async () => ({ role: "assistant", content: "A tuple is immutable." }) },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  assert.deepEqual(await agent.run("What is a tuple?"), {
    text: "A tuple is immutable.",
    executions: [],
  });
});

test("executes a NIM tool call and returns the grounded final answer", async () => {
  const requests: ChatMessage[][] = [];
  const responses: Array<ChatMessage & { role: "assistant" }> = [
    {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "call-1",
        type: "function",
        function: {
          name: "execute_code",
          arguments: JSON.stringify({ language: "python", code: "print(sum(range(101)))" }),
        },
      }],
    },
    { role: "assistant", content: "The result is 5,050." },
  ];
  const agent = new ConversationAgent(
    { complete: async (messages) => { requests.push(structuredClone(messages)); return responses.shift()!; } },
    {
      execute: async () => ({
        kind: "success",
        stdout: "5050\n",
        stderr: "",
        exitCode: 0,
        durationMs: 20,
        artifacts: [],
      }),
    },
  );

  const result = await agent.run("Calculate the sum from zero through one hundred.");
  assert.equal(result.text, "The result is 5,050.");
  assert.equal(result.executions[0]?.code, "print(sum(range(101)))");
  assert.deepEqual(requests[1]?.at(-1), {
    role: "tool",
    tool_call_id: "call-1",
    content: JSON.stringify(result.executions[0]?.outcome),
  });
});

test("caps sandbox output included in the next NIM request", async () => {
  const requests: ChatMessage[][] = [];
  let completion = 0;
  const agent = new ConversationAgent(
    {
      complete: async (messages) => {
        requests.push(structuredClone(messages));
        completion += 1;
        return completion === 1
          ? {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call-1",
                type: "function",
                function: { name: "execute_code", arguments: '{"language":"python","code":"print()"}' },
              }],
            }
          : { role: "assistant", content: "Output was truncated." };
      },
    },
    {
      execute: async () => ({
        kind: "success",
        stdout: "x".repeat(20_000),
        stderr: "",
        exitCode: 0,
        durationMs: 1,
        artifacts: [],
      }),
    },
  );

  await agent.run("Make long output");
  const toolMessage = requests[1]?.at(-1);
  assert.equal(toolMessage?.role, "tool");
  assert.match(toolMessage!.content, /\[output truncated\]/);
  assert.ok(Buffer.byteLength(toolMessage!.content) < 17_000);
});

test("rejects malformed tool arguments before sandbox execution", async () => {
  const agent = new ConversationAgent(
    {
      complete: async () => ({
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call-1",
          type: "function",
          function: { name: "execute_code", arguments: "not-json" },
        }],
      }),
    },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  await assert.rejects(() => agent.run("Run something"), /malformed execute_code arguments/);
});