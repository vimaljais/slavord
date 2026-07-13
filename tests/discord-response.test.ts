import assert from "node:assert/strict";
import test from "node:test";
import { splitDiscordMessage } from "../src/discord/response.ts";

test("keeps every Discord response chunk within the message limit", () => {
  const chunks = splitDiscordMessage("word ".repeat(2_000));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 2_000));
  assert.equal(chunks.join(" ").replaceAll(/\s+/g, " ").trim(), "word ".repeat(2_000).trim());
});

test("provides a useful fallback for an empty model response", () => {
  assert.deepEqual(splitDiscordMessage(""), ["The agent returned an empty response."]);
});