import assert from "node:assert/strict";
import test from "node:test";
import {
  extractVoiceActivation,
  isEndFollowUpCommand,
  isPlausibleTranscript,
  isStopSpeakingCommand,
  isUtteranceLongEnough,
} from "../src/voice/activation.ts";

test("accepts the bot name and strips it from a voice request", () => {
  assert.equal(
    extractVoiceActivation("Hey Mac, calculate six times seven"),
    "calculate six times seven",
  );
  assert.equal(extractVoiceActivation("Mac: explain tuples"), "explain tuples");
  assert.equal(extractVoiceActivation("Max, explain tuples"), "explain tuples");
  assert.equal(extractVoiceActivation("Mek, explain tuples"), "explain tuples");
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

test("recognizes deliberate follow-up session commands", () => {
  assert.equal(isEndFollowUpCommand("stop Mac"), true);
  assert.equal(isEndFollowUpCommand("Mac, stop listening"), true);
  assert.equal(isEndFollowUpCommand("Hey Mac go to sleep."), true);
  assert.equal(isEndFollowUpCommand("sleep Mac"), true);
  assert.equal(isEndFollowUpCommand("stop"), false);
  assert.equal(isEndFollowUpCommand("Mac, explain sleep"), false);
});

test("rejects background speech without the bot name", () => {
  assert.equal(extractVoiceActivation("calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Slavord, calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Orbit, calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Mike, calculate six times seven"), undefined);
  assert.equal(extractVoiceActivation("Mark, calculate six times seven"), undefined);
});

test("rejects transcripts that are too long for the captured audio", () => {
  assert.equal(isPlausibleTranscript("Mac, what time is it?", 1_200), true);
  assert.equal(isPlausibleTranscript("x".repeat(73), 940), false);
  assert.equal(isPlausibleTranscript("x".repeat(399), 4_900), false);
  assert.equal(isPlausibleTranscript("Mac", 0), false);
});

test("requires an utterance to exceed the GPU processing threshold", () => {
  assert.equal(isUtteranceLongEnough(1_999, 2_000), false);
  assert.equal(isUtteranceLongEnough(2_000, 2_000), false);
  assert.equal(isUtteranceLongEnough(2_001, 2_000), true);
});