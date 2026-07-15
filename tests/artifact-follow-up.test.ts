import assert from "node:assert/strict";
import test from "node:test";
import { classifyArtifactFollowUp } from "../src/discord/artifact-follow-up.ts";

test("classifies artifact status, resend, and revision follow-ups", () => {
  assert.equal(classifyArtifactFollowUp("Where is the presentation?"), "status");
  assert.equal(classifyArtifactFollowUp("Is it ready?"), "status");
  assert.equal(classifyArtifactFollowUp("Send the file again"), "resend");
  assert.equal(classifyArtifactFollowUp("Post it again"), "resend");
  assert.equal(classifyArtifactFollowUp("Add two slides about Mars"), "revise");
  assert.equal(classifyArtifactFollowUp("Make it more colorful"), "revise");
  assert.equal(classifyArtifactFollowUp("Tell me about Mars"), undefined);
});