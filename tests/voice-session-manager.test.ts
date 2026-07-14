import assert from "node:assert/strict";
import test from "node:test";
import {
  VoiceSessionManager,
  type VoiceConnectionHandle,
} from "../src/voice/session-manager.ts";

function createHarness() {
  let destroyed = false;
  let speaking = false;
  let spokenPcm: Buffer | AsyncIterable<Buffer> | undefined;
  let destroyedListener = () => {};
  const connection: VoiceConnectionHandle = {
    destroy: () => {
      destroyed = true;
      destroyedListener();
    },
    onDestroyed: (listener) => {
      destroyedListener = listener;
    },
    isSpeaking: () => speaking,
    speak: async (pcm) => {
      spokenPcm = pcm;
    },
    stopSpeaking: () => {
      speaking = false;
    },
    setListening: () => {},
  };
  const manager = new VoiceSessionManager<string>({
    connect: async () => connection,
  });
  return {
    manager,
    wasDestroyed: () => destroyed,
    spokenPcm: () => spokenPcm,
    setSpeaking: (value: boolean) => {
      speaking = value;
    },
    destroyExternally: () => destroyedListener(),
  };
}

const request = {
  guildId: "guild-1",
  voiceChannelId: "voice-1",
  textChannelId: "text-1",
  startedBy: "user-1",
  channel: "voice-1",
};

test("joins listening, then stops, resumes, and leaves", async () => {
  const harness = createHarness();
  const joined = await harness.manager.join(request);
  assert.equal(joined.kind, "joined");
  assert.equal(harness.manager.session?.listening, true);
  assert.equal(harness.manager.stop("guild-1"), "stopped");
  assert.equal(harness.manager.session?.listening, false);
  assert.equal(harness.manager.listen("guild-1"), "listening");
  assert.equal(harness.manager.session?.listening, true);
  assert.equal(harness.manager.leave("guild-1"), true);
  assert.equal(harness.wasDestroyed(), true);
  assert.equal(harness.manager.session, undefined);
});

test("plays speech through the active voice connection", async () => {
  const harness = createHarness();
  await harness.manager.join(request);
  const pcm = Buffer.from("speech");
  assert.equal(await harness.manager.speak("guild-1", pcm), "spoken");
  assert.equal(harness.spokenPcm(), pcm);
  assert.equal(await harness.manager.speak("other-guild", pcm), "not_connected");
});

test("streams speech through the active voice connection", async () => {
  const harness = createHarness();
  await harness.manager.join(request);
  const stream = (async function* () {
    yield Buffer.from("first");
    yield Buffer.from("second");
  })();
  assert.equal(await harness.manager.speak("guild-1", stream), "spoken");
  assert.equal(harness.spokenPcm(), stream);
});

test("reports and stops active speech", async () => {
  const harness = createHarness();
  await harness.manager.join(request);
  harness.setSpeaking(true);
  assert.equal(harness.manager.isSpeaking("guild-1"), true);
  assert.equal(harness.manager.stopSpeaking("guild-1"), true);
  assert.equal(harness.manager.isSpeaking("guild-1"), false);
  assert.equal(harness.manager.stopSpeaking("guild-1"), false);
});

test("allows only one active voice session", async () => {
  const harness = createHarness();
  await harness.manager.join(request);
  const result = await harness.manager.join({
    ...request,
    guildId: "guild-2",
    voiceChannelId: "voice-2",
  });
  assert.equal(result.kind, "busy");
});

test("clears session state when Discord destroys the connection", async () => {
  const harness = createHarness();
  await harness.manager.join(request);
  harness.destroyExternally();
  assert.equal(harness.manager.session, undefined);
});