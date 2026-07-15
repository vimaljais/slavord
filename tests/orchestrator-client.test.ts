import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { OrchestratorClient } from "../src/orchestrator/client.ts";

let server: Server;
let baseUrl: string;

before(async () => {
  server = createServer((request, response) => {
    if (request.url === "/health") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ status: "ok", timestamp: "2026-07-13T00:00:00Z" }));
      return;
    }
    const mode = request.headers["x-test-mode"];
    response.setHeader("Content-Type", "application/json");

    if (mode === "bad-request") {
      response.writeHead(400).end(JSON.stringify({ message: "bad arguments" }));
      return;
    }
    if (mode === "auth") {
      response.writeHead(401).end(JSON.stringify({ message: "unauthorized" }));
      return;
    }
    if (mode === "internal") {
      response.writeHead(500).end(JSON.stringify({ message: "failed to start" }));
      return;
    }

    const result =
      mode === "timeout"
        ? { stdout: "", stderr: "", exitCode: null, timedOut: true, durationMs: 20_000 }
        : mode === "code-failure"
          ? { stdout: "", stderr: "NameError", exitCode: 1, timedOut: false, durationMs: 20 }
          : mode === "invalid-artifact"
            ? { stdout: "", stderr: "", exitCode: 0, timedOut: false, durationMs: 10,
                artifacts: [{ name: "deck.pptx", url: 42, contentType: "x", sizeBytes: 4 }] }
            : { stdout: "42\n", stderr: "", exitCode: 0, timedOut: false, durationMs: 10 };
    response.end(JSON.stringify(result));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

function clientFor(mode?: string) {
  return new OrchestratorClient({
    baseUrl,
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        headers: { ...init?.headers, ...(mode ? { "X-Test-Mode": mode } : {}) },
      }),
  });
}

const request = { language: "python" as const, code: "print(42)" };

test("checks orchestrator health", async () => {
  assert.deepEqual(await clientFor().health(), {
    ok: true,
    timestamp: "2026-07-13T00:00:00Z",
  });
});

test("classifies successful execution", async () => {
  assert.equal((await clientFor().execute(request)).kind, "success");
});

test("classifies user-code failure", async () => {
  assert.equal((await clientFor("code-failure").execute(request)).kind, "code_failure");
});

test("classifies timeout", async () => {
  assert.equal((await clientFor("timeout").execute(request)).kind, "timeout");
});

test("classifies HTTP failures", async () => {
  assert.equal((await clientFor("bad-request").execute(request)).kind, "bad_request");
  assert.equal((await clientFor("auth").execute(request)).kind, "auth_failure");
  assert.equal((await clientFor("internal").execute(request)).kind, "unavailable");
});

test("rejects invalid arguments without making a request", async () => {
  const client = new OrchestratorClient({
    fetch: () => {
      throw new Error("fetch should not be called");
    },
  });
  const result = await client.execute({
    language: "python",
    code: "print(42)",
    timeoutMs: 999,
  });
  assert.equal(result.kind, "bad_request");
});

test("classifies connection failure as unavailable", async () => {
  const client = new OrchestratorClient({ baseUrl: "http://127.0.0.1:1" });
  assert.equal((await client.execute(request)).kind, "unavailable");
});

test("rejects malformed artifact metadata", async () => {
  assert.equal((await clientFor("invalid-artifact").execute(request)).kind, "unavailable");
});