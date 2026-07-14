# English-Only Voice Migration Plan

## Decision Boundary

Remove Hindi from the **voice path**: spoken input, wake activation, generated
voice replies, and TTS. Keep `/ask` text multilingual in the first migration.
Text-only Hindi has negligible speech-runtime cost and can be removed later as
a separate product decision.

Do not change the live behavior until the English checkpoints pass the recorded
voice corpus and latency benchmarks below. The current implementation remains
the rollback point.

## Why This Helps

Deleting Hindi branches alone produces little performance improvement. The
meaningful savings come from English-specialized Whisper checkpoints and fixed
English decoding:

- Current AI runtime RSS is approximately 1.43 GiB after startup.
- Cached `openai/whisper-large-v3-turbo` occupies 1.6 GiB on disk.
- Cached `openai/whisper-small.en` occupies 927 MiB on disk.
- Current multilingual `openai/whisper-tiny` wake model occupies 149 MiB.
- Kokoro already shares one 82M-parameter model between languages, so removing
  its Hindi pipeline simplifies routing and startup but is not the main memory
  saving.

The expected optimization is lower GPU memory and transcription cost from the
English STT checkpoint, plus better English wake precision from an English-only
wake model. Exact latency, VRAM, and recall must be measured locally rather
than assumed.

## Target Architecture

```text
Discord PCM
  -> duration filter
  -> CPU energy VAD
  -> English wake model ("Mac" / "Hey Mac")
  -> English GPU STT
  -> English-only NIM voice prompt
  -> English Kokoro or Magpie TTS
```

The existing 30-second per-user follow-up lease remains unchanged. During that
lease, VAD still runs but wake detection is skipped. Only accepted audio reaches
the GPU STT model.

## Model Selection

Benchmark these configurations against the same audio set:

| Configuration | Wake model | GPU STT | Purpose |
| --- | --- | --- | --- |
| Baseline | `openai/whisper-tiny` | `openai/whisper-large-v3-turbo` | Current quality and latency |
| Conservative | `openai/whisper-tiny.en` | `openai/whisper-large-v3-turbo` forced to English | Isolate wake and decoding gains |
| Optimized | `openai/whisper-tiny.en` | `openai/whisper-small.en` | Primary lower-memory candidate |

Adopt `small.en` only if it meets the quality gate. Otherwise retain
`large-v3-turbo` with English forced during generation. Do not choose a model
only from parameter count; Discord compression, room noise, names, and accents
are the deciding inputs.

## Phase 1: Benchmark Harness

Create a private local corpus that is not committed:

- At least 30 wake requests: `Mac`, `Hey Mac`, short and long requests.
- At least 20 English requests across the microphones and accents in use.
- At least 30 negatives: ordinary conversation, music, typing, and near words
  such as `max`, `map`, and `mark`.
- Include quiet, clipped, and noisy samples from actual Discord Opus capture.

For each configuration record:

- Wake true-positive and false-positive rates.
- Word error rate or manually accepted transcription rate.
- Activation, STT, and end-to-end p50/p95 latency.
- Process RSS after startup.
- `torch.cuda.memory_allocated()` and `torch.cuda.max_memory_allocated()` after
  model load and after inference.
- Startup duration and model cache size.

Acceptance gates:

- At least 95% wake recall on clear `Mac` samples.
- No more than one false wake in the negative corpus.
- At least 95% acceptable transcripts on clear English requests.
- No regression in the existing noise and hallucination rejection tests.
- Lower peak VRAM or at least 20% lower GPU STT latency to justify changing the
  full transcription checkpoint.

## Phase 2: Runtime Conversion

Update `apps/ai-runtime/app/main.py`:

1. Default `WAKE_WORD_MODEL` to `openai/whisper-tiny.en`.
2. Prompt only with `Mac`; remove the Devanagari wake prompt and matcher.
3. Force English generation for both wake and full transcription inference.
4. Benchmark, then default `WHISPER_MODEL` to `openai/whisper-small.en` only if
   it passes Phase 1.
5. Return `language: "en"` as a compatibility field; remove language-token
   inspection and script-based detection.
6. Replace the TTS pipeline map with one English pipeline and one English
   voice. Make `/v1/speech` reject any language other than `en`.
7. Remove `KOKORO_HINDI_VOICE` and Hindi startup work.
8. Add the selected checkpoint and peak VRAM to `/health` and startup logs.

Keep the response schema stable in this phase so the bot and runtime can roll
back independently.

## Phase 3: Bot Simplification

Update the TypeScript application:

- `src/voice/activation.ts`: accept only `Mac` and English stop commands.
- `src/tts/client.ts`: collapse `SpeechLanguage` to `"en"`; remove script and
  input-language routing.
- `src/tts/magpie-client.ts`: remove the Hindi voice and always request `en-US`.
- `src/discord/bot.ts`: stop routing from detected language and always request
  English speech.
- `src/agent/conversation-agent.ts`: force English for voice turns. Keep text
  `/ask` language inference when no voice language is supplied.
- `.env.example`: remove Hindi voice variables and document the selected
  English checkpoints.

Channel memory may contain older Hindi turns during a rolling deployment.
Clear in-memory conversation state on deployment so those turns cannot pull an
English voice response back into Devanagari.

## Phase 4: Tests and Documentation

Replace bilingual tests with English-only contracts:

- Wake activation accepts `Mac` and `Hey Mac`, rejects `मैक` and near words.
- Stop commands remain wake-aware and English-only.
- TTS always sends `en` or `en-US` and has no alternate voice branch.
- NIM voice requests always contain an English-only instruction.
- Runtime speech rejects unsupported language values.
- English checkpoint health and logging fields are validated.
- The CPU VAD, GPU gating, follow-up lease, memory, tools, and `/forget` tests
  remain unchanged.

Update README examples and remove claims of bilingual voice support. State
clearly that `/ask` text remains multilingual if that compatibility is kept.

## Rollout

1. Run the corpus against the current baseline and save aggregate metrics only.
2. Deploy `tiny.en` wake detection with the existing GPU model.
3. Observe wake rejection and activation logs for one normal usage session.
4. Deploy the winning GPU STT checkpoint and compare the same metrics.
5. Remove Hindi TTS and bot routing only after STT quality is accepted.
6. Delete stale Hindi model cache files only after the rollback window closes.

Rollback immediately if wake recall drops below 95%, false activations increase,
or accepted English transcript quality regresses. Rollback requires only
restoring the previous environment defaults and code revision; no persisted
conversation schema changes are involved.

## Out of Scope

- Removing multilingual `/ask` text support.
- Persisting raw audio or transcripts for benchmarking.
- Training a custom wake model before the English Whisper baseline is measured.
- Changing channel or user memory behavior.