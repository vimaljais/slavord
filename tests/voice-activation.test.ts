import assert from "node:assert/strict";
import test from "node:test";
import { extractVoiceActivation, isStopSpeakingCommand } from "../src/voice/activation.ts";

test("accepts the bot name and strips it from a voice request", () => {
  assert.equal(
    extractVoiceActivation("Hey Mac, calculate six times seven"),
    "calculate six times seven",
  );
  assert.equal(extractVoiceActivation("Mac: explain tuples"), "explain tuples");
  assert.equal(extractVoiceActivation("मैक, आसमान नीला क्यों है?"), "आसमान नीला क्यों है?");
});

test("recognizes deliberate stop-speaking commands", () => {
  assert.equal(isStopSpeakingCommand("stop"), true);
  assert.equal(isStopSpeakingCommand("Mac, stop speaking."), true);
  assert.equal(isStopSpeakingCommand("Hey Mac be quiet"), true);
  assert.equal(isStopSpeakingCommand("मैक, बोलना बंद करो।"), true);
  assert.equal(isStopSpeakingCommand("रुको"), true);
  assert.equal(isStopSpeakingCommand("Mac, explain why"), false);
  assert.equal(isStopSpeakingCommand("background noise"), false);
});

test("rejects background speech without the bot name", () => {
  assert.equal(extractVoiceActivation("calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Slavord, calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Orbit, calculate six times seven"), undefined);
});