import assert from "node:assert/strict";
import test from "node:test";
import {
  ConversationAgent,
  formatSpokenResponse,
  shouldOfferExecution,
} from "../src/agent/conversation-agent.ts";
import type { ChatMessage, ChatTool } from "../src/llm/nvidia-nim-client.ts";

test("answers directly without executing code", async () => {
  let offeredTools: ChatTool[] | undefined;
  const agent = new ConversationAgent(
    {
      complete: async (_messages, tools) => {
        offeredTools = tools;
        return { role: "assistant", content: "A tuple is immutable." };
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  assert.deepEqual(await agent.run("What is a tuple?"), {
    text: "A tuple is immutable.",
    executions: [],
  });
  assert.equal(offeredTools, undefined);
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

test("keeps spoken responses short and strips non-speech formatting", () => {
  const longThirdSentence = "This third sentence must never be spoken because the answer is already complete.";
  assert.equal(
    formatSpokenResponse(`**Paris** is the capital. It's in northern France. ${longThirdSentence}`),
    "Paris is the capital. It's in northern France.",
  );
  const capped = formatSpokenResponse(`Here is the answer: ${"detail ".repeat(80)}`);
  assert.ok(capped.length <= 260);
  assert.match(capped, /\.\.\.$/);
  assert.equal(
    formatSpokenResponse("पहला वाक्य। दूसरा वाक्य। तीसरा वाक्य नहीं बोलना चाहिए।"),
    "पहला वाक्य। दूसरा वाक्य।",
  );
});

test("offers code execution only for explicit coding intent", () => {
  assert.equal(shouldOfferExecution("Why is the sky blue?"), false);
  assert.equal(shouldOfferExecution("How are you today?"), false);
  assert.equal(shouldOfferExecution("What can you help me with?"), false);
  assert.equal(shouldOfferExecution("What is Python used for?"), false);
  assert.equal(shouldOfferExecution("Explain code execution"), false);
  assert.equal(shouldOfferExecution("Calculate 37 times 41"), true);
  assert.equal(shouldOfferExecution("Run this in Python"), true);
  assert.equal(shouldOfferExecution("Use JavaScript to compute the total"), true);
  assert.equal(shouldOfferExecution("इसका हिसाब लगाओ"), true);
});