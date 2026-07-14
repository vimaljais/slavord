import assert from "node:assert/strict";
import test from "node:test";
import { VoiceAdmissionController } from "../src/voice/admission.ts";

test("admits only one GPU request per voice session", () => {
  const admission = new VoiceAdmissionController();
  const first = admission.tryAcquire("guild");

  assert.ok(first);
  assert.equal(admission.tryAcquire("guild"), undefined);

  first.release();
  assert.ok(admission.tryAcquire("guild"));
});

test("isolates GPU admission across voice sessions", () => {
  const admission = new VoiceAdmissionController();

  assert.ok(admission.tryAcquire("one"));
  assert.ok(admission.tryAcquire("two"));
});

test("a released lease cannot clear a newer generation", () => {
  const admission = new VoiceAdmissionController();
  const first = admission.tryAcquire("guild")!;
  first.release();
  const second = admission.tryAcquire("guild")!;

  first.release();

  assert.equal(admission.tryAcquire("guild"), undefined);
  second.release();
});