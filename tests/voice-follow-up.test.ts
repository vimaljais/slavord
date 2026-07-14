import assert from "node:assert/strict";
import test from "node:test";
import { VoiceFollowUpTracker } from "../src/voice/follow-up.ts";

test("allows only the activated user during the follow-up window", () => {
  let now = 1_000;
  const tracker = new VoiceFollowUpTracker(30_000, () => now);

  tracker.activate("guild", "user-one");

  assert.equal(tracker.isActive("guild", "user-one"), true);
  assert.equal(tracker.isActive("guild", "user-two"), false);
  now = 31_000;
  assert.equal(tracker.isActive("guild", "user-one"), false);
});

test("clears all follow-up leases when a guild voice session ends", () => {
  const tracker = new VoiceFollowUpTracker(30_000);
  tracker.activate("guild", "one");
  tracker.activate("guild", "two");
  tracker.activate("other", "one");

  tracker.clearGuild("guild");

  assert.equal(tracker.isActive("guild", "one"), false);
  assert.equal(tracker.isActive("guild", "two"), false);
  assert.equal(tracker.isActive("other", "one"), true);
});

test("clears only the selected user's follow-up lease", () => {
  const tracker = new VoiceFollowUpTracker(30_000);
  tracker.activate("guild", "one");
  tracker.activate("guild", "two");

  tracker.clear("guild", "one");

  assert.equal(tracker.isActive("guild", "one"), false);
  assert.equal(tracker.isActive("guild", "two"), true);
});