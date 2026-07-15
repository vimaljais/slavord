import assert from "node:assert/strict";
import test from "node:test";
import {
  ArtifactJobOrchestrator,
  selectArtifactFormat,
} from "../src/agent/artifact-job-orchestrator.ts";
import type { ChatMessage, ChatTool } from "../src/llm/nvidia-nim-client.ts";
import type { ExecuteCodeOutcome } from "../src/orchestrator/client.ts";

const artifact = {
  name: "briefing.pptx",
  url: "http://localhost:8091/objects/123e4567-e89b-42d3-a456-426614174000/briefing.pptx",
  contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  sizeBytes: 1_024,
};

const successfulArtifact: ExecuteCodeOutcome = {
  kind: "success",
  stdout: "validation passed: 8 slides",
  stderr: "",
  exitCode: 0,
  durationMs: 50,
  artifacts: [artifact],
};

test("selects format-specific artifact guidance", () => {
  assert.equal(selectArtifactFormat("Make a PowerPoint deck"), "pptx");
  assert.equal(selectArtifactFormat("Build an Excel workbook"), "xlsx");
  assert.equal(selectArtifactFormat("Export this as PDF"), "pdf");
  assert.equal(selectArtifactFormat("Write a project memo"), "docx");
  assert.equal(selectArtifactFormat("Create a PNG image"), "general");
});

test("offers execution directly and uses format-specific instructions", async () => {
  const offeredTools: Array<ChatTool[] | undefined> = [];
  const requests: ChatMessage[][] = [];
  let completion = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (messages, tools) => {
        requests.push(structuredClone(messages));
        offeredTools.push(tools);
        completion += 1;
        return completion === 1
          ? executionCall("create-1")
          : { role: "assistant", content: "Created and validated briefing.pptx." };
      },
    },
    { execute: async () => successfulArtifact },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  const result = await orchestrator.run("Create a PowerPoint about reliable APIs");

  assert.deepEqual(offeredTools[0]?.map((tool) => tool.function.name), ["execute_code"]);
  assert.equal(offeredTools[1], undefined);
  assert.match(requests[0]?.[0]?.content ?? "", /PPTX quality workflow/);
  assert.doesNotMatch(requests[0]?.[0]?.content ?? "", /XLSX quality workflow/);
  assert.match(requests[0]?.[0]?.content ?? "", /inspect it programmatically/);
  assert.equal(result.executions[0]?.outcome.kind, "success");
  assert.equal(result.text, "Created and validated briefing.pptx.");
});

test("lets the planner research before generating the deliverable", async () => {
  const toolChoices: unknown[] = [];
  const requests: ChatMessage[][] = [];
  let completion = 0;
  let searched = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (messages, _tools, toolChoice) => {
        requests.push(structuredClone(messages));
        toolChoices.push(toolChoice);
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
                arguments: JSON.stringify({ query: "current API reliability research", topic: "general" }),
              },
            }],
          };
        }
        return completion === 2
          ? executionCall("create-1")
          : { role: "assistant", content: "The researched deck is attached." };
      },
    },
    { execute: async () => successfulArtifact },
    {
      search: async (input) => {
        searched += 1;
        return {
          query: input.query,
          results: [{
            title: "API report",
            url: "https://example.test/report",
            content: "Reliability improved.",
            publishedDate: "2026-01-10",
          }],
        };
      },
    },
  );

  await orchestrator.run("Create a current PowerPoint about reliable APIs");

  assert.equal(searched, 1);
  assert.deepEqual(toolChoices.slice(0, 3), [
    { type: "function", function: { name: "web_search" } },
    { type: "function", function: { name: "execute_code" } },
    "auto",
  ]);
  assert.equal(requests[1]?.at(-1)?.role, "tool");
  assert.match(requests[1]?.at(-1)?.content ?? "", /API report/);
});

test("handles multiple tool calls from one assistant response", async () => {
  const requests: ChatMessage[][] = [];
  let completion = 0;
  let searches = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (messages) => {
        requests.push(structuredClone(messages));
        completion += 1;
        if (completion === 1) {
          return {
            role: "assistant",
            content: null,
            tool_calls: [
              searchCall("search-1", "API reliability principles"),
              searchCall("search-2", "API resilience checklist"),
            ],
          };
        }
        return completion === 2
          ? executionCall("create-1")
          : { role: "assistant", content: "The researched deck is attached." };
      },
    },
    { execute: async () => successfulArtifact },
    {
      search: async (input) => {
        searches += 1;
        return { query: input.query, results: [] };
      },
    },
  );

  const result = await orchestrator.run("Create a current API reliability deck");

  assert.equal(searches, 2);
  assert.equal(result.executions.length, 1);
  assert.deepEqual(requests[1]?.slice(-2).map((message) => message.role), ["tool", "tool"]);
  assert.deepEqual(
    requests[1]?.slice(-2).map((message) => message.role === "tool" ? message.tool_call_id : ""),
    ["search-1", "search-2"],
  );
});

test("allows bounded research when the model requests it before stable generation", async () => {
  let completion = 0;
  let searches = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async () => {
        completion += 1;
        if (completion === 1) {
          return {
            role: "assistant",
            content: null,
            tool_calls: [searchCall("search-1", "useful supporting evidence")],
          };
        }
        return completion === 2
          ? executionCall("create-1")
          : { role: "assistant", content: "The file is attached." };
      },
    },
    { execute: async () => successfulArtifact },
    { search: async (input) => {
      searches += 1;
      return { query: input.query, results: [] };
    } },
  );

  const result = await orchestrator.run("Create a PowerPoint about API design");

  assert.equal(searches, 1);
  assert.equal(result.executions.length, 1);
});

test("redirects premature execution back to required research", async () => {
  const requests: ChatMessage[][] = [];
  let completion = 0;
  let searches = 0;
  let executions = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (messages) => {
        requests.push(structuredClone(messages));
        completion += 1;
        if (completion === 1) return executionCall("premature-1");
        if (completion === 2) {
          return {
            role: "assistant",
            content: null,
            tool_calls: [searchCall("search-1", "current API design trends")],
          };
        }
        return completion === 3
          ? executionCall("create-1")
          : { role: "assistant", content: "The file is attached." };
      },
    },
    { execute: async () => {
      executions += 1;
      return successfulArtifact;
    } },
    { search: async (input) => {
      searches += 1;
      return { query: input.query, results: [] };
    } },
  );

  const result = await orchestrator.run("Create a current PowerPoint about API design");

  assert.match(requests[1]?.at(-1)?.content ?? "", /required_next_tool.*web_search/);
  assert.equal(searches, 1);
  assert.equal(executions, 1);
  assert.equal(result.executions.length, 1);
});

test("forces execution when the planner tries to finish without a file", async () => {
  const toolChoices: unknown[] = [];
  let completion = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (_messages, _tools, toolChoice) => {
        toolChoices.push(toolChoice);
        completion += 1;
        if (completion === 1) {
          return { role: "assistant", content: "I can make that." };
        }
        return completion === 2
          ? executionCall("create-1")
          : { role: "assistant", content: "The file is attached." };
      },
    },
    { execute: async () => successfulArtifact },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  await orchestrator.run("Create a PowerPoint");

  assert.deepEqual(toolChoices[0], {
    type: "function",
    function: { name: "execute_code" },
  });
  assert.deepEqual(toolChoices[1], {
    type: "function",
    function: { name: "execute_code" },
  });
});

test("repairs a failed generation within a bounded execution budget", async () => {
  const toolChoices: unknown[] = [];
  const requests: ChatMessage[][] = [];
  let completion = 0;
  let execution = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async (_messages, _tools, toolChoice) => {
        requests.push(structuredClone(_messages));
        toolChoices.push(toolChoice);
        completion += 1;
        return completion <= 2
          ? executionCall(`create-${completion}`)
          : { role: "assistant", content: "The repaired file is attached." };
      },
    },
    {
      execute: async () => {
        execution += 1;
        return execution === 1
          ? {
              kind: "code_failure",
              stdout: "validation failed: blank slide",
              stderr: "",
              exitCode: 1,
              durationMs: 20,
              artifacts: [],
            }
          : successfulArtifact;
      },
    },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  const result = await orchestrator.run("Create a PowerPoint");

  assert.equal(result.executions.length, 2);
  assert.deepEqual(toolChoices[1], {
    type: "function",
    function: { name: "execute_code" },
  });
  assert.match(requests[1]?.at(-1)?.content ?? "", /repair_required/);
  assert.match(requests[1]?.at(-1)?.content ?? "", /materially changed complete code/);
});

test("rejects repeated executions that never produce a deliverable", async () => {
  let completion = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async () => {
        completion += 1;
        return executionCall(`create-${completion}`);
      },
    },
    {
      execute: async () => ({
        kind: "success",
        stdout: "validation ran but no output was written",
        stderr: "",
        exitCode: 0,
        durationMs: 10,
        artifacts: [],
      }),
    },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  await assert.rejects(
    () => orchestrator.run("Create a PowerPoint"),
    /failed after 3 sandbox attempts.*validation ran but no output was written/,
  );
});

test("honors cancellation before starting an artifact job", async () => {
  const controller = new AbortController();
  controller.abort();
  let completed = false;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async () => {
        completed = true;
        return { role: "assistant", content: "not reached" };
      },
    },
    { execute: async () => successfulArtifact },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  await assert.rejects(
    () => orchestrator.run("Create a PowerPoint", undefined, [], controller.signal),
    (error: unknown) => error instanceof DOMException && error.name === "AbortError",
  );
  assert.equal(completed, false);
});

test("replaces echoed tool JSON with a concise artifact status", async () => {
  let completion = 0;
  const orchestrator = new ArtifactJobOrchestrator(
    {
      complete: async () => {
        completion += 1;
        return completion === 1
          ? executionCall("create-1")
          : { role: "assistant", content: JSON.stringify({ language: "python", code: "print('large tool payload')" }) };
      },
    },
    { execute: async () => successfulArtifact },
    { search: async (input) => ({ query: input.query, results: [] }) },
  );

  const result = await orchestrator.run("Create a PowerPoint");

  assert.equal(result.text, "The requested file is complete and attached.");
});

function executionCall(id: string) {
  return {
    role: "assistant" as const,
    content: null,
    tool_calls: [{
      id,
      type: "function" as const,
      function: {
        name: "execute_code",
        arguments: JSON.stringify({
          language: "python",
          code: "print('generate and validate')",
          timeoutMs: 20_000,
        }),
      },
    }],
  };
}

function searchCall(id: string, query: string) {
  return {
    id,
    type: "function" as const,
    function: {
      name: "web_search",
      arguments: JSON.stringify({ query, topic: "general" }),
    },
  };
}