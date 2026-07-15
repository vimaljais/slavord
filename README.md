# Discord Voice Agent

Initial development follows [discord-voice-agent-plan.md](discord-voice-agent-plan.md). The current slice is a typed client for the existing Sandbox Orchestrator; it validates requests and keeps successful execution, user-code failure, timeout, authentication failure, bad arguments, and infrastructure outage distinct.

## Prerequisites

- Node.js 22.6 or newer
- The sibling `sandbox-orchestrator` repository and its runner images

## Docker startup

The default Compose stack runs the Discord bot and the complete FastAPI AI
runtime, including Whisper and Kokoro. It also registers Discord commands before
the bot starts. Configure `.env`, install ROCm 7.2.4 and ROCDXG 1.2.0 in WSL,
then start everything with:

```bash
docker compose up --build -d --wait
```

Successful startup reports `ai-runtime` as healthy, `discord-register` as
exited with code 0, and `bot` as running. View state and logs with:

```bash
npm run docker:status
npm run docker:logs
```

Stop containers without deleting the host model cache:

```bash
npm run docker:down
```

The stack mounts `${HF_CACHE_PATH:-$HOME/.cache/huggingface}` into the AI
container, so existing Whisper and Kokoro downloads are reused. No service port
is published to Windows; the bot reaches `http://ai-runtime:8100` through the
private Compose network. The sandbox orchestrator remains a host service at
`http://host.docker.internal:8090` until its Docker host-path translation is
implemented. Override that endpoint with `ORCHESTRATOR_DOCKER_BASE_URL`.

## Try the client

The CLI reads `ORCHESTRATOR_BASE_URL`, `ORCHESTRATOR_API_TOKEN`, and `MAX_CODE_BYTES` from the environment.

```bash
npm run cli -- health
npm run cli -- execute --language python --code "print(sum(range(101)))"
npm run cli -- execute --language typescript --file ./example.ts --timeout 10000
```

## NVIDIA NIM agent

Set `NVIDIA_API_KEY` in your shell or an untracked `.env` file. The application never puts this key in model messages or sandbox requests. The default hosted endpoint and model are:

```dotenv
NVIDIA_NIM_BASE_URL=https://integrate.api.nvidia.com/v1
NVIDIA_NIM_MODEL=meta/llama-3.1-8b-instruct
TAVILY_API_KEY=
```

With the Sandbox Orchestrator running, send a text prompt through NVIDIA NIM:

```bash
npm run cli -- chat --prompt "Use Python to calculate the first 20 Fibonacci numbers and their sum."
```

The agent offers tools according to the request. `execute_code` is available for explicit run, calculate, or test requests. When `TAVILY_API_KEY` is set, freshness-sensitive requests expose `web_search` through the official Tavily SDK for current events, news, weather, prices, scores, schedules, elections, office holders, and releases. Stable questions do not spend search credits, while requests needing both current data and calculation can use both tools.

Requests to create presentations, documents, spreadsheets, PDFs, charts,
images, archives, or data files use `create_artifact`. The isolated Python
runner includes `python-pptx`, `python-docx`, `openpyxl`, ReportLab,
Matplotlib, Pandas, NumPy, and Pillow. Generated files are written to
`/tmp/outputs/`, uploaded by the orchestrator, validated by the bot, and
attached directly to Discord when they fit its request-size limit. Configure
the trusted public and internal retrieval endpoints with
`ARTIFACT_PUBLIC_BASE_URL` and `ARTIFACT_DOWNLOAD_BASE_URL`.
Voice artifact requests are acknowledged immediately in voice and in the
linked text channel. Generation then runs in the background and posts the
finished file or a failure notice to that channel. Set `NVIDIA_ARTIFACT_MODEL`
to override the dedicated artifact orchestrator's default `openai/gpt-oss-120b`
model without slowing ordinary conversational turns. Set
`NVIDIA_ARTIFACT_FALLBACK_MODEL` to opt into a secondary tool-capable model;
`NVIDIA_ARTIFACT_FALLBACK_AFTER_MS` controls how long the primary gets before
the client switches to that model for the rest of the job. The orchestrator
routes current or explicitly researched requests through Tavily before forcing
sandbox execution, and routes stable requests directly to execution. It applies format-specific quality
rules for PPTX, DOCX, XLSX, and PDF files, and requires in-sandbox validation
before accepting a deliverable. Format guidance uses a progressive skills flow:
the orchestrator routes against the skill catalog, loads only the selected
format's full instructions into the job, and then lets the model plan research
and execution. This avoids spending a model round on skill selection while
keeping unrelated skill bodies out of context. A model response may request multiple tools; the
orchestrator executes each call in order and returns a matching tool result for
each before continuing. `NVIDIA_ARTIFACT_MAX_TOKENS` controls the generated-code
budget, and `VOICE_ARTIFACT_JOB_TIMEOUT_MS` bounds the whole background job.
Artifact jobs require `TAVILY_API_KEY`.

The bot needs `View Channel`, `Send Messages`, and `Attach Files` in the text
channel used for `/join`. If Discord denies channel delivery, generation still
continues and the bot attempts to send the completed file directly to the
requesting user.

Web results are limited to five sources with bounded snippets. Mac treats page text as untrusted evidence, compares results when possible, and names source publications and dates without reading raw URLs aloud. Generated tool arguments are validated outside the model, and each stdout/stderr value returned from the sandbox is limited to 16 KiB.

## Discord bot

The development bot uses guild-scoped commands so changes appear immediately. Configure `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, and `DISCORD_GUILD_ID` in `.env`, then register commands whenever their definitions change:

```bash
npm run discord:register
```

Start the gateway client:

```bash
npm run bot
```

Available commands:

- `/ask prompt:<text>` sends a request to NVIDIA NIM and attaches generated code and complete sandbox results when code is executed.
- `/join` connects to the caller's current voice channel, enables listening state, and posts a visible consent notice.
- `/listen` resumes audio capture and transcription after `/stop`.
- `/stop` immediately disables listening state without disconnecting.
- `/leave` destroys the connection and discards the linked channel's in-memory conversation.
- `/status` checks service health and reports the number of remembered turns in the current channel.
- `/forget` immediately clears the current channel's conversation, including while a request is in progress.

The bot requests only View Channels, Send Messages, Attach Files, Connect, and Speak. It does not require Administrator or privileged Gateway intents. Voice transport uses the standard Guilds and Guild Voice States intents.

Run the classification tests without a live orchestrator:

```bash
npm test
```

While listening is enabled, the bot subscribes separately to each speaker, ends an utterance after 600 ms of silence, rejects clips of two seconds or less before AI processing, limits clips to 30 seconds, and converts Discord's 48 kHz stereo audio to 16 kHz mono WAV. Longer clips first pass frame-based energy VAD on CPU. Speech outside a follow-up window then uses the already-loaded GPU Whisper model to detect “Mac” or “मैक”; accepted audio continues to full transcription. Audio is discarded after processing.

## Speech-to-text runtime

The local FastAPI service loads multilingual `openai/whisper-large-v3-turbo` on the ROCm GPU and accepts 16 kHz mono WAV at `POST /v1/transcriptions`. It automatically detects English or Hindi and returns `language: "en"` or `language: "hi"`. On this WSL machine, the runtime enables `HSA_ENABLE_DXG_DETECTION=1` so PyTorch can see the RX 9070 XT.

The environment currently reuses the verified ROCm PyTorch installation at `/home/mini/projects/job-ops/gpu/.venv` through a local `.pth` file, while keeping FastAPI and Transformers dependencies isolated under `apps/ai-runtime/.venv`.

Verify that the Windows GPU is visible through WSL and inside Docker before
building the full AI runtime image:

```bash
npm run gpu:smoke
```

The first run downloads AMD's pinned ROCm 7.2.1 PyTorch wheel and builds a local
smoke image. A successful result names the GPU and reports
`"computationResult": 2048.0`. The container receives only `/dev/dxg`, runs
without network access or Linux capabilities, and fails instead of silently
falling back to CPU. It mounts the host's `/opt/rocm-7.2.4` userspace and WSL
`libdxcore.so` read-only, avoiding roughly 10 GB of duplicate ROCm math libraries
inside the image. Install the matching ROCm 7.2.4 and ROCDXG 1.2.0 host runtime
before running the check. This profile is specific to AMD ROCm on WSL; native
Linux uses `/dev/kfd` and `/dev/dri` instead.

```bash
npm run ai-runtime
npm run bot
```

Join a Discord voice channel and run `/join`. Listening starts immediately. In English, say “Mac, calculate six times seven.” In Hindi, say “मैक, आसमान नीला क्यों है?” Mac answers in the same language and speaks in the voice channel. Voice turns do not post ordinary transcripts or responses in the text channel. For generated files, Mac immediately confirms the background job in voice and text, then posts the finished file to the text channel linked by `/join`. `/ask` remains text-based and waits for its result.

After Mac completes a response, the same speaker has a 30-second follow-up window and can continue without repeating the wake name. Other speakers still need “Mac” or “मैक”. Say “stop Mac”, “Mac, stop listening”, or “Mac, go to sleep” to close your follow-up window immediately; the next request must use the wake name. `/stop`, `/leave`, `/forget`, and expiry also close the follow-up window. Configure its duration with `VOICE_FOLLOW_UP_MS`.

Kokoro chooses its phonemizer from the generated response script: Latin-script responses use the English voice and Devanagari responses use the Hindi voice. Whisper's detected language is logged for diagnostics but cannot route English text through Hindi pronunciation when detection is uncertain.

The AI runtime loads the shared 82M-parameter `hexgrad/Kokoro-82M` model on CPU alongside Whisper on the ROCm GPU. Kokoro uses `af_heart` for English and `hf_alpha` for Hindi, generates 24 kHz audio, and is substantially more natural than the former Piper voice. Model weights and voices download automatically on first startup. Install dependencies with:

```bash
apps/ai-runtime/.venv/bin/pip install -r apps/ai-runtime/requirements.txt
```

Set `KOKORO_ENGLISH_VOICE`, `KOKORO_HINDI_VOICE`, or `KOKORO_SPEED` to tune speech. Other bundled Hindi choices include `hf_beta`, `hm_omega`, and `hm_psi`. `TTS_BASE_URL` defaults to `AI_RUNTIME_BASE_URL`. Speech is converted in-process to Discord's 48 kHz stereo PCM, so FFmpeg is not required.

Kokoro remains the default and offline fallback. To use a reachable NVIDIA Magpie TTS NIM instead, configure:

```dotenv
TTS_PROVIDER=magpie
MAGPIE_TTS_BASE_URL=http://your-magpie-host:9000
MAGPIE_TTS_API_KEY=
MAGPIE_ENGLISH_VOICE=Magpie-Multilingual.EN-US.Aria
MAGPIE_HINDI_VOICE=Magpie-Multilingual.HI-IN.Sofia
```

Magpie uses the documented `/v1/audio/synthesize_online` endpoint. Audio starts playing while PCM chunks are still arriving, and stop commands cancel Discord playback without waiting for the full response. Neutral speech is the default; obvious positive or sensitive wording selects restrained Happy or Calm voice variants. A self-hosted Speech NIM requires a supported NVIDIA GPU, so this AMD/ROCm machine must use Kokoro locally or point `MAGPIE_TTS_BASE_URL` at a remote Magpie deployment.

Spoken answers use complete sentences within a 600-character budget. Broad questions receive the key point first instead of a long monologue. During playback, ordinary microphone activity is captured but does not stop Mac by itself. Say “stop”, “stop speaking”, or “Mac, stop” in English; say “रुको”, “चुप”, or “मैक, बोलना बंद करो” in Hindi. A new valid request beginning with “Mac” or “मैक” also interrupts the current answer after transcription.

The default hosted model is `meta/llama-3.1-8b-instruct`, with thinking disabled and a 768-token generation limit. In a local API Catalog benchmark it returned a short answer in about 0.37 seconds and a valid `execute_code` tool call in about 0.44 seconds. The previously configured `z-ai/glm-5.2` took about 1.73 and 3.28 seconds respectively. Actual latency still depends on NVIDIA queueing, transcription length, and whether sandbox execution is requested.

Mac is a general conversational assistant first. General knowledge, explanations, advice, brainstorming, casual conversation, and questions about programming are answered directly. The sandbox tool is offered to the model only when the user explicitly asks to calculate, run, execute, test, or create a downloadable artifact, which prevents ordinary conversation from being misclassified as code execution.

Mac remembers successful user and assistant turns within each Discord text channel, so `/ask` follow-ups and voice requests from a session joined in that channel share context. Speaker display names distinguish people in a group conversation. Memory is held only in the bot process, never stores raw audio or tool output, and disappears on restart, `/forget`, or `/leave` for the linked voice session. By default it retains at most 20 complete turns and 12,000 characters; tune these bounds with `MEMORY_MAX_TURNS` and `MEMORY_MAX_CHARACTERS`.

Logs are JSON lines and intentionally omit tokens, raw audio, generated code, full transcripts, and model responses. Useful events include `speaker_started`, `utterance_captured`, `transcription_started`, `transcription_completed`, `activation_rejected`, `voice_agent_turn_started`, `speech_synthesis_started`, `speech_stream_ready`, `playback_started`, `playback_completed`, `playback_interrupted`, and `voice_agent_turn_completed`.

For an accepted request, the expected bot log sequence is:

```text
command_received -> connection_start -> connection_ready -> listening_changed
speaker_started -> utterance_captured -> transcription_started
transcription_completed -> voice_agent_turn_started -> speech_synthesis_started
speech_stream_ready -> playback_started -> playback_completed
voice_agent_turn_completed
```

If speech does not begin with “Mac” or “मैक”, the sequence ends with `activation_rejected`. If the AI runtime is unavailable, it ends with `utterance_pipeline_failed`. `/status` reports sandbox, speech-to-text model/GPU, connection, and listening readiness independently.

Only one bot process may run from this workspace. A second `npm run bot` now exits with the PID of the existing process instead of racing to answer the same Discord interaction. Voice activation uses `VOICE_MIN_CONFIDENCE=0.35` by default; values from `0` to `1` are accepted when tuning for a microphone or room. Clips shorter than `VOICE_MIN_UTTERANCE_MS=600` are discarded before activation. CPU VAD defaults to `VOICE_VAD_RMS_THRESHOLD=0.003` with `VOICE_VAD_MIN_SPEECH_MS=120`; wake detection defaults to `WAKE_WORD_MIN_CONFIDENCE=0.20`. Rejected activation logs identify short audio, missing speech, or a missing wake word before GPU transcription. For temporary speech-recognition debugging, set `LOG_TRANSCRIPTS=true`; this adds the recognized text to `transcription_completed`. Leave it false normally so transcripts are not written to logs.