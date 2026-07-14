import assert from "node:assert/strict";
import test from "node:test";
import {
  ConversationMemoryStore,
  conversationKey,
} from "../src/agent/conversation-memory.ts";

test("stores successful conversation pairs in message order", () => {
  const memory = new ConversationMemoryStore();
  memory.append("guild:channel", "Asha: My project is Atlas.", "Got it, your project is Atlas.");

  assert.deepEqual(memory.history("guild:channel"), [
    { role: "user", content: "Asha: My project is Atlas." },
    { role: "assistant", content: "Got it, your project is Atlas." },
  ]);
  assert.equal(memory.turnCount("guild:channel"), 1);
});

test("bounds history by complete turns and character budget", () => {
  const memory = new ConversationMemoryStore({ maxTurns: 2, maxCharacters: 19 });
  memory.append("key", "first", "one");
  memory.append("key", "second", "two");
  memory.append("key", "third", "three");

  assert.deepEqual(memory.history("key"), [
    { role: "user", content: "second" },
    { role: "assistant", content: "two" },
    { role: "user", content: "third" },
    { role: "assistant", content: "three" },
  ]);
});

test("isolates channels and clears only the requested conversation", () => {
  const memory = new ConversationMemoryStore();
  const first = conversationKey("guild", "one");
  const second = conversationKey("guild", "two");
  memory.append(first, "hello", "hi");
  memory.append(second, "different", "channel");

  assert.equal(memory.clear(first), true);
  assert.deepEqual(memory.history(first), []);
  assert.equal(memory.turnCount(second), 1);
  assert.equal(memory.clear(first), false);
});

test("does not restore memory from a turn that finishes after forget", () => {
  const memory = new ConversationMemoryStore();
  const revision = memory.revision("key");

  memory.clear("key");

  assert.equal(memory.append("key", "late request", "late response", revision), false);
  assert.deepEqual(memory.history("key"), []);
});