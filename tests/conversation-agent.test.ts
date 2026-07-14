import assert from "node:assert/strict";
import test from "node:test";
import {
  ConversationAgent,
  formatSpokenResponse,
  shouldOfferExecution,
  shouldOfferWebSearch,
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

test("does not speak a provider response truncated at its token limit", async () => {
  const agent = new ConversationAgent(
    {
      complete: async () => ({
        role: "assistant",
        content: "This answer ends in the middle of",
        finishReason: "length",
      }),
    },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  await assert.rejects(() => agent.run("Explain something"), /truncated.*token limit/i);
});

test("grounds voice response language and uses a relaxed style", async () => {
  let systemMessage = "";
  const agent = new ConversationAgent(
    {
      complete: async (messages) => {
        systemMessage = messages[0]?.content ?? "";
        return { role: "assistant", content: "Yeah, that's the whole idea." };
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  await agent.run("What's the idea?", "en");
  assert.match(systemMessage, /speech was detected as English/);
  assert.match(systemMessage, /chill, warm friend/);
  assert.match(systemMessage, /Avoid customer-service phrases/);
});

test("includes bounded conversation history before a follow-up request", async () => {
  let request: ChatMessage[] = [];
  const agent = new ConversationAgent(
    {
      complete: async (messages) => {
        request = structuredClone(messages);
        return { role: "assistant", content: "Atlas is your project." };
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
  );

  await agent.run("What is its name?", "en", [
    { role: "user", content: "Asha: My project is called Atlas." },
    { role: "assistant", content: "Got it, your project is called Atlas." },
  ]);

  assert.deepEqual(request.slice(1), [
    { role: "user", content: "Asha: My project is called Atlas." },
    { role: "assistant", content: "Got it, your project is called Atlas." },
    { role: "user", content: "What is its name?" },
  ]);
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

test("keeps spoken responses complete and strips non-speech formatting", () => {
  const thirdSentence = "This third sentence completes the explanation.";
  assert.equal(
    formatSpokenResponse(`**Paris** is the capital. It's in northern France. ${thirdSentence}`),
    `Paris is the capital. It's in northern France. ${thirdSentence}`,
  );
  const completeSentence = `Here is the answer: ${"detail ".repeat(70).trim()}.`;
  const omittedSentence = `This sentence should not be partially spoken: ${"extra ".repeat(30).trim()}.`;
  const capped = formatSpokenResponse(`${completeSentence} ${omittedSentence}`);
  assert.equal(capped, completeSentence);
  assert.doesNotMatch(capped, /\.\.\.$/);
  assert.equal(
    formatSpokenResponse("पहला वाक्य। दूसरा वाक्य। तीसरा वाक्य नहीं बोलना चाहिए।"),
    "पहला वाक्य। दूसरा वाक्य। तीसरा वाक्य नहीं बोलना चाहिए।",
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

test("offers web search for freshness-sensitive questions", () => {
  assert.equal(shouldOfferWebSearch("What is the latest AI news?"), true);
  assert.equal(shouldOfferWebSearch("Who is the current prime minister?"), true);
  assert.equal(shouldOfferWebSearch("आज की ताज़ा खबर क्या है?"), true);
  assert.equal(shouldOfferWebSearch("What's the newest stable Node version?"), true);
  assert.equal(shouldOfferWebSearch("Is the service available right now?"), true);
  assert.equal(shouldOfferWebSearch("इस महीने बाजार की दर क्या है?"), true);
  assert.equal(shouldOfferWebSearch("Why is the sky blue?"), false);
});

test("searches Tavily and grounds the final response in web evidence", async () => {
  const offeredTools: ChatTool[][] = [];
  const toolChoices: unknown[] = [];
  const responses: Array<ChatMessage & { role: "assistant" }> = [
    {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "search-1",
        type: "function",
        function: {
          name: "web_search",
          arguments: JSON.stringify({ query: "latest AI news", topic: "news" }),
        },
      }],
    },
    { role: "assistant", content: "Reuters reports a new AI release today." },
  ];
  const agent = new ConversationAgent(
    {
      complete: async (_messages, tools, toolChoice) => {
        offeredTools.push(tools ?? []);
        toolChoices.push(toolChoice);
        return responses.shift()!;
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
    {
      search: async (input) => ({
        query: input.query,
        answer: "A new model launched.",
        results: [{
          title: "New AI model launches",
          url: "https://example.test/news",
          content: "The model launched today.",
          publishedDate: "2026-07-14",
        }],
      }),
    },
  );

  const result = await agent.run("What is the latest AI news?");
  assert.equal(result.text, "Reuters reports a new AI release today.");
  assert.deepEqual(offeredTools[0]?.map((tool) => tool.function.name), ["web_search"]);
  assert.deepEqual(toolChoices[0], {
    type: "function",
    function: { name: "web_search" },
  });
  assert.equal(toolChoices[1], "auto");
});

test("keeps direct web lookups to two complete sentences without splitting prices", async () => {
  let completion = 0;
  const agent = new ConversationAgent(
    {
      complete: async () => {
        completion += 1;
        return completion === 1
          ? {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "search-1",
                type: "function",
                function: {
                  name: "web_search",
                  arguments: JSON.stringify({ query: "latest NVIDIA stock price", topic: "general" }),
                },
              }],
            }
          : {
              role: "assistant",
              content: "NVIDIA is trading at $165.23. The quote is from Nasdaq on July 14. NVIDIA designs graphics processors and AI chips.",
            };
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  const result = await agent.run("What is the latest price of NVIDIA stock?");

  assert.equal(result.text, "NVIDIA is trading at $165.23. The quote is from Nasdaq on July 14.");
});

test("replaces a post-search announcement with an answer without searching twice", async () => {
  let completion = 0;
  let searches = 0;
  const offeredToolNames: string[][] = [];
  const agent = new ConversationAgent(
    {
      complete: async (_messages, tools) => {
        offeredToolNames.push((tools ?? []).map((tool) => tool.function.name));
        completion += 1;
        if (completion === 1) {
          return {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "search-1",
              type: "function",
              function: {
                name: "web_search",
                arguments: JSON.stringify({ query: "latest AI news", topic: "news" }),
              },
            }],
          };
        }
        return completion === 2
          ? { role: "assistant", content: "I will do a web search." }
          : { role: "assistant", content: "Reuters reports that the new model launched today." };
      },
    },
    { execute: async () => { throw new Error("must not execute"); } },
    {
      search: async (input) => {
        searches += 1;
        return { query: input.query, answer: "A new model launched.", results: [] };
      },
    },
  );

  const result = await agent.run("What is the latest AI news?");

  assert.equal(result.text, "Reuters reports that the new model launched today.");
  assert.equal(searches, 1);
  assert.deepEqual(offeredToolNames, [["web_search"], ["web_search"], []]);
});

test("rejects a current answer that bypasses web search", async () => {
  const agent = new ConversationAgent(
    { complete: async () => ({ role: "assistant", content: "I remember the answer." }) },
    { execute: async () => { throw new Error("not called"); } },
    { search: async () => ({ query: "", results: [] }) },
  );
  await assert.rejects(
    () => agent.run("Who is the current president?"),
    /did not use web_search/,
  );
});

test("requires Tavily configuration for current questions", async () => {
  let completionCalled = false;
  const agent = new ConversationAgent(
    {
      complete: async () => {
        completionCalled = true;
        return { role: "assistant", content: "Stale answer." };
      },
    },
    { execute: async () => { throw new Error("not called"); } },
  );
  await assert.rejects(
    () => agent.run("What's happening today?"),
    /requires web search.*TAVILY_API_KEY/i,
  );
  assert.equal(completionCalled, false);
});

test("offers web and code tools together when both are needed", async () => {
  const offeredToolNames: string[][] = [];
  let completion = 0;
  const agent = new ConversationAgent(
    {
      complete: async (_messages, tools) => {
        offeredToolNames.push((tools ?? []).map((tool) => tool.function.name));
        completion += 1;
        return completion === 1
          ? {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "search-1",
                type: "function",
                function: {
                  name: "web_search",
                  arguments: JSON.stringify({ query: "current gold price", topic: "general" }),
                },
              }],
            }
          : { role: "assistant", content: "Ten grams is worth the current calculated amount." };
      },
    },
    { execute: async () => { throw new Error("not called"); } },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );
  await agent.run("Look up the current gold price and calculate the value of ten grams.");
  assert.deepEqual(offeredToolNames, [
    ["execute_code", "web_search"],
    ["execute_code", "web_search"],
  ]);
});