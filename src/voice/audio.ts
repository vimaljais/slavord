const INPUT_SAMPLE_RATE = 48_000;
const OUTPUT_SAMPLE_RATE = 16_000;
const INPUT_CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;

export function pcm48StereoToWav16Mono(pcm: Buffer): {
  wav: Buffer;
  durationMs: number;
} {
  const inputFrameBytes = INPUT_CHANNELS * BYTES_PER_SAMPLE;
  const inputFrames = Math.floor(pcm.length / inputFrameBytes);
  const outputFrames = Math.floor(inputFrames / 3);
  const mono = Buffer.allocUnsafe(outputFrames * BYTES_PER_SAMPLE);

  for (let outputFrame = 0; outputFrame < outputFrames; outputFrame += 1) {
    let sum = 0;
    for (let offset = 0; offset < 3; offset += 1) {
      const inputFrame = outputFrame * 3 + offset;
      const byteOffset = inputFrame * inputFrameBytes;
      sum += pcm.readInt16LE(byteOffset);
      sum += pcm.readInt16LE(byteOffset + BYTES_PER_SAMPLE);
    }
    mono.writeInt16LE(Math.round(sum / 6), outputFrame * BYTES_PER_SAMPLE);
  }

  return {
    wav: encodeWav(mono, OUTPUT_SAMPLE_RATE, 1),
    durationMs: Math.round((inputFrames / INPUT_SAMPLE_RATE) * 1_000),
  };
}

export function wavPcm16MonoToPcm48Stereo(wav: Buffer): Buffer {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" ||
      wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("TTS audio must be a RIFF/WAVE file.");
  }

  let sampleRate: number | undefined;
  let pcm: Buffer | undefined;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const chunkId = wav.toString("ascii", offset, offset + 4);
    const chunkSize = wav.readUInt32LE(offset + 4);
    const dataOffset = offset + 8;
    const dataEnd = dataOffset + chunkSize;
    if (dataEnd > wav.length) {
      throw new Error("TTS WAV contains a truncated chunk.");
    }
    if (chunkId === "fmt ") {
      if (chunkSize < 16 || wav.readUInt16LE(dataOffset) !== 1 ||
          wav.readUInt16LE(dataOffset + 2) !== 1 || wav.readUInt16LE(dataOffset + 14) !== 16) {
        throw new Error("TTS WAV must contain 16-bit mono PCM.");
      }
      sampleRate = wav.readUInt32LE(dataOffset + 4);
    } else if (chunkId === "data") {
      pcm = wav.subarray(dataOffset, dataEnd);
    }
    offset = dataEnd + (chunkSize % 2);
  }
  if (!sampleRate || !pcm) {
    throw new Error("TTS WAV is missing format or audio data.");
  }

  return pcm16MonoToPcm48Stereo(pcm, sampleRate);
}

export function pcm16MonoToPcm48Stereo(pcm: Buffer, sampleRate: number): Buffer {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error("TTS PCM sample rate must be a positive integer.");
  }
  const inputFrames = Math.floor(pcm.length / BYTES_PER_SAMPLE);
  if (inputFrames === 0) {
    return Buffer.alloc(0);
  }
  const outputFrames = Math.round(inputFrames * INPUT_SAMPLE_RATE / sampleRate);
  const stereo = Buffer.allocUnsafe(outputFrames * INPUT_CHANNELS * BYTES_PER_SAMPLE);
  for (let outputFrame = 0; outputFrame < outputFrames; outputFrame += 1) {
    const sourcePosition = outputFrame * sampleRate / INPUT_SAMPLE_RATE;
    const firstFrame = Math.min(Math.floor(sourcePosition), inputFrames - 1);
    const secondFrame = Math.min(firstFrame + 1, inputFrames - 1);
    const fraction = sourcePosition - firstFrame;
    const firstSample = pcm.readInt16LE(firstFrame * BYTES_PER_SAMPLE);
    const secondSample = pcm.readInt16LE(secondFrame * BYTES_PER_SAMPLE);
    const sample = Math.round(firstSample + (secondSample - firstSample) * fraction);
    const byteOffset = outputFrame * INPUT_CHANNELS * BYTES_PER_SAMPLE;
    stereo.writeInt16LE(sample, byteOffset);
    stereo.writeInt16LE(sample, byteOffset + BYTES_PER_SAMPLE);
  }
  return stereo;
}

function encodeWav(pcm: Buffer, sampleRate: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * BYTES_PER_SAMPLE;
  const blockAlign = channels * BYTES_PER_SAMPLE;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}