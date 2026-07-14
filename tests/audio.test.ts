import assert from "node:assert/strict";
import test from "node:test";
import {
  pcm48StereoToWav16Mono,
  wavPcm16MonoToPcm48Stereo,
} from "../src/voice/audio.ts";

test("converts 48 kHz stereo PCM to a 16 kHz mono WAV", () => {
  const pcm = Buffer.alloc(48_000 * 2 * 2);
  for (let frame = 0; frame < 48_000; frame += 1) {
    pcm.writeInt16LE(1_200, frame * 4);
    pcm.writeInt16LE(600, frame * 4 + 2);
  }

  const result = pcm48StereoToWav16Mono(pcm);
  assert.equal(result.durationMs, 1_000);
  assert.equal(result.wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(result.wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(result.wav.readUInt32LE(24), 16_000);
  assert.equal(result.wav.readUInt16LE(22), 1);
  assert.equal(result.wav.readInt16LE(44), 900);
  assert.equal(result.wav.length, 44 + 16_000 * 2);
});

test("converts mono PCM WAV audio to Discord 48 kHz stereo PCM", () => {
  const input = Buffer.alloc(48_000 * 2 * 2);
  for (let frame = 0; frame < 48_000; frame += 1) {
    input.writeInt16LE(1_200, frame * 4);
    input.writeInt16LE(600, frame * 4 + 2);
  }
  const { wav } = pcm48StereoToWav16Mono(input);

  const output = wavPcm16MonoToPcm48Stereo(wav);
  assert.equal(output.length, 48_000 * 2 * 2);
  assert.equal(output.readInt16LE(0), 900);
  assert.equal(output.readInt16LE(2), 900);
  assert.equal(output.readInt16LE(output.length - 4), 900);
});