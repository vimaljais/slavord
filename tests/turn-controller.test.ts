import assert from "node:assert/strict";
import test from "node:test";
import { TurnController } from "../src/agent/turn-controller.ts";

test("cancels the active turn and makes it stale", () => {
  const turns = new TurnController();
  const turn = turns.start("channel");

  assert.equal(turns.cancel("channel"), true);
  assert.equal(turn.signal.aborted, true);
  assert.equal(turn.isCurrent(), false);
  assert.equal(turns.cancel("channel"), false);
});

test("a stale turn cannot finish a newer turn", () => {
  const turns = new TurnController();
  const first = turns.start("channel");
  const second = turns.start("channel");

  first.finish();

  assert.equal(first.signal.aborted, true);
  assert.equal(second.isCurrent(), true);
  assert.equal(turns.cancel("channel"), true);
});

test("isolates cancellation by conversation", () => {
  const turns = new TurnController();
  const first = turns.start("one");
  const second = turns.start("two");

  turns.cancel("one");

  assert.equal(first.signal.aborted, true);
  assert.equal(second.isCurrent(), true);
});