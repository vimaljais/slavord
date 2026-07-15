import assert from "node:assert/strict";
import test from "node:test";
import { ArtifactDeliveryService } from "../src/discord/artifact-delivery.ts";

const id = "123e4567-e89b-42d3-a456-426614174000";
const artifact = {
  name: "deck.pptx",
  url: `http://public.example/objects/${id}/deck.pptx`,
  contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  sizeBytes: 4,
};

test("downloads a trusted artifact from the internal base URL", async () => {
  let requested = "";
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    downloadBaseUrl: "http://blob-store:8091",
    fetch: async (input) => {
      requested = String(input);
      return new Response("deck", { headers: { "Content-Length": "4" } });
    },
  });

  const result = await service.prepare([artifact]);
  assert.equal(requested, `http://blob-store:8091/objects/${id}/deck.pptx`);
  assert.equal(result.attachments.length, 1);
  assert.deepEqual(result.links, []);
});

test("accepts a chunked artifact response without Content-Length", async () => {
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    fetch: async () => new Response("deck"),
  });

  const result = await service.prepare([artifact]);
  assert.equal(result.attachments.length, 1);
});

test("rejects model-controlled and malformed artifact URLs", async () => {
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    fetch: async () => { throw new Error("must not fetch"); },
  });

  await assert.rejects(
    () => service.prepare([{ ...artifact, url: `http://169.254.169.254/objects/${id}/deck.pptx` }]),
    /untrusted artifact URL/,
  );
  await assert.rejects(
    () => service.prepare([{ ...artifact, url: "http://public.example/not-an-object" }]),
    /untrusted artifact URL/,
  );
});

test("rejects unsupported generated file types", async () => {
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    fetch: async () => { throw new Error("must not fetch"); },
  });

  await assert.rejects(
    () => service.prepare([{ ...artifact, name: "installer.exe",
      url: `http://public.example/objects/${id}/installer.exe` }]),
    /unsupported artifact file type/i,
  );
});

test("uses a trusted public link when the Discord attachment budget is exceeded", async () => {
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    maxTotalBytes: 3,
    fetch: async () => { throw new Error("must not fetch"); },
  });

  const result = await service.prepare([artifact]);
  assert.equal(result.attachments.length, 0);
  assert.deepEqual(result.links, [artifact.url]);
});

test("rejects artifact responses that exceed their declared size", async () => {
  const service = new ArtifactDeliveryService({
    trustedBaseUrl: "http://public.example",
    fetch: async () => new Response("too large"),
  });

  await assert.rejects(() => service.prepare([artifact]), /size changed|declared size/);
});