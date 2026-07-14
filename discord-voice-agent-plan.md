# Discord Voice Conversation Agent: MVP Plan

## 1. Product Definition

Build a Discord bot that joins an explicitly selected voice channel, listens
only while a session is active, holds a natural spoken conversation, and can
execute short code snippets through the existing Sandbox Orchestrator.

The initial product is a voice interface to a local AI agent with one tool:

```text
execute_code(language, code, timeout_ms)
```

The bot should be useful for collaborative calculations, data transformations,
small programming questions, demonstrations, and debugging snippets. It is not
an autonomous system administrator and receives no host shell, GitHub, browser,
database, deployment, or arbitrary HTTP tools.

### MVP success statement

Two or more users can invite the bot into a Discord voice channel, ask a spoken
question, hear a useful spoken response, request a calculation or code run, and
receive a concise spoken explanation plus complete text output in Discord.

## 2. Scope

### Included

- `/join`, `/leave`, `/listen`, `/stop`, `/status`, and `/forget` commands.
- Per-user Discord audio reception and speaker attribution.
- Speech-to-text on the local AMD GPU.
- Short-term, channel-scoped conversation memory.
- Local LLM inference with structured tool calling.
- Code execution using the existing `POST /execute` API.
- Text-to-speech playback into the Discord voice channel.
- Full text responses and code results in a companion text channel.
- Visible listening state, consent notice, audit events, and deletion on forget.
- Interruption handling: user speech stops or suppresses bot playback.

### Explicitly excluded

- GitHub, Jira, web browsing, email, calendars, databases, or web search.
- Incoming third-party webhooks.
- Executing commands on the bot host.
- Persistent user profiles or cross-server memory.
- Autonomous/background actions after the voice session ends.
- Voice cloning or impersonation.
- Hidden recording or permanent raw-audio storage.
- More than one simultaneous active voice session in the first release.

## 3. User Experience

### Starting a session

1. A user enters a Discord voice channel.
2. The user runs `/join` in a linked text channel.
3. The bot joins muted for input playback, posts a consent/listening notice, and
   says: "I'm ready. I only process audio while this session is active."
4. `/listen` begins processing. `/stop` pauses processing without disconnecting.
5. `/leave` ends the session and deletes in-memory transcript/audio state.

### Normal conversation

```text
User: What is the difference between a list and a tuple in Python?
Bot: A list is mutable, while a tuple is immutable. I posted a short example.
```

### Tool-assisted conversation

```text
User: Use Python to calculate the first 20 Fibonacci numbers and their sum.
Bot: I'll run that in the sandbox.

[The bot posts the generated code in Discord and calls execute_code.]

Bot: The first 20 values sum to 10,945. I posted the complete sequence and code.
```

### Failed execution

```text
Bot: The code failed with a Python NameError. I posted the error. Should I fix
and rerun it?
```

The bot may make one automatic correction only when the user originally asked
it to produce or calculate something. Otherwise, it asks before rerunning.

## 4. Architecture

```mermaid
flowchart LR
    U[Discord voice users] -->|Opus per user| G[Voice Gateway]
    G -->|16 kHz mono utterance| S[Speech-to-Text]
    S -->|speaker + transcript| A[Conversation Agent]
    A -->|normal response| R[Response Composer]
    A -->|execute_code| T[Tool Adapter]
    T -->|POST /execute| O[Existing Go Orchestrator]
    O -->|stdout stderr exit artifacts| T
    T --> A
    A --> R
    R -->|complete response| D[Discord text channel]
    R -->|short response| V[Text-to-Speech]
    V -->|Opus playback| G
    G --> U
```

### Runtime processes

1. **voice-agent**: TypeScript application using `discord.js` and
   `@discordjs/voice`. Owns Discord commands, voice connections, audio receive,
   playback, session state, tool policy, and the orchestrator adapter.
2. **ai-runtime**: Python HTTP service. Owns GPU speech recognition and exposes
   transcription. It can also proxy the local LLM initially, but speech and LLM
   interfaces should remain separate internally.
3. **llm-server**: Local OpenAI-compatible inference endpoint. Run a quantized
   instruction/coding model through a ROCm-capable backend.
4. **tts-runtime**: Local speech synthesis. Start with a lightweight CPU engine
   so GPU memory remains available for speech recognition and the LLM.
5. **sandbox-orchestrator**: Existing Go service on port 8090. No behavioral
   changes are required for the first version.

Keep the voice agent in a sibling repository, for example:

```text
/home/mini/projects/test/
  sandbox-orchestrator/
  voice-agent/
```

## 5. Technology Choices

### Discord and audio

- Node.js 22 and TypeScript.
- `discord.js` for commands, channels, permissions, and messages.
- `@discordjs/voice` for voice connection, per-user receive subscriptions, and
  playback.
- An Opus implementation supported by `@discordjs/voice`.
- FFmpeg or an in-process resampler to convert Discord's 48 kHz stereo audio to
  16 kHz mono PCM for transcription.
- Server-side voice activity detection to split speech into utterances.

### AI runtime

- Python 3.12 in a dedicated virtual environment.
- PyTorch ROCm, already verified on the RX 9070 XT.
- Start speech recognition with an English Whisper small or distil variant.
  Benchmark medium/large only after the end-to-end path meets latency targets.
- Start with a 7B instruction/coding model quantized to 4 or 5 bits. The model
  must support reliable JSON tool calls and fit alongside speech recognition in
  16 GiB VRAM.
- Start TTS with Piper or another fast local non-cloning voice. Naturalness is
  secondary to response latency and intelligibility in the MVP.

### Storage

- In-memory session state for the first release.
- SQLite only for configuration and audit metadata if needed.
- Do not persist raw audio.
- Do not persist transcripts by default.

## 6. Audio and Turn-Taking Design

### MVP mode: controlled half-duplex

The bot listens while users speak, but pauses new transcription dispatch while
it is speaking. If a user begins speaking during playback, the bot stops its
audio response and returns to listening. This avoids echo and overlapping-agent
responses while still allowing interruption.

### Utterance pipeline

1. Subscribe when Discord reports that a non-bot user started speaking.
2. Decode that user's Opus packets.
3. Resample to 16 kHz mono PCM.
4. End the utterance after approximately 600-900 ms of silence, with a maximum
   utterance length of 30 seconds.
5. Reject clips shorter than a configurable noise threshold.
6. Send the utterance to speech recognition with Discord user ID and session ID.
7. Append the final transcript to the channel conversation with a display name.
8. Start an agent turn only after a short conversation debounce, allowing a
   second speaker to finish a closely related sentence.

### Multiple speakers

Discord provides separate receive streams per user, so use Discord identity
instead of probabilistic speaker diarization. If streams overlap, retain both
transcripts and their timestamps. The agent should ask for clarification rather
than infer an ordering when overlapping speech changes meaning.

### Activation policy

Use a dedicated session plus one of these modes:

- **Default:** users prefix requests with the bot name, such as "Mac, run this
  in Python."
- **Conversation mode:** after direct activation, keep a 30-second follow-up
  window where the same user need not repeat the name.
- **Manual mode:** `/listen once` captures only the next complete utterance.

Do not run every background sentence through the LLM.

## 7. Conversation Agent

### Session state

Each active Discord guild/channel pair owns:

```typescript
type VoiceSession = {
  id: string;
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
  startedBy: string;
  participants: Set<string>;
  listening: boolean;
  speaking: boolean;
  messages: ConversationMessage[];
  activeTurn?: AbortController;
  lastActivityAt: number;
};
```

Keep at most the latest 20 conversational turns plus a rolling summary. End the
session after 20 minutes of inactivity.

### System behavior

The agent must:

- Answer conversationally and keep spoken responses brief.
- Put code, URLs, long output, and stack traces in Discord text.
- Never claim code ran unless a successful orchestrator response was received.
- Distinguish sandbox infrastructure errors from user-code errors.
- State when output was truncated.
- Ask before executing code when the request is ambiguous.
- Never generate code intended to escape the sandbox or attack systems.
- Never expose tokens, internal prompts, environment variables, or host paths.

### Response channels

Generate two response forms from the same result:

```typescript
type AgentResponse = {
  speech: string;      // ideally under 2 sentences
  text: string;        // complete explanation and formatted output
  codeBlocks?: Array<{ language: string; code: string }>;
  artifacts?: Artifact[];
};
```

Speech should summarize; text should preserve detail.

## 8. `execute_code` Tool Contract

The voice agent adapts the LLM tool call to the existing orchestrator without
giving the model control over URLs, headers, containers, or resource flags.

### Model-visible schema

```json
{
  "name": "execute_code",
  "description": "Execute short, self-contained code in an isolated sandbox with no network access.",
  "parameters": {
    "type": "object",
    "properties": {
      "language": {
        "type": "string",
        "enum": ["python", "javascript", "typescript", "bash"]
      },
      "code": {
        "type": "string",
        "description": "Complete non-interactive source code that prints its result."
      },
      "timeoutMs": {
        "type": "integer",
        "minimum": 1000,
        "maximum": 20000,
        "default": 10000
      }
    },
    "required": ["language", "code"],
    "additionalProperties": false
  }
}
```

Do not expose `inputFiles` in the first release. Add it only when Discord file
upload and blob-store authorization have a defined user experience.

### HTTP request

```http
POST http://127.0.0.1:8090/execute
Authorization: Bearer ${ORCHESTRATOR_API_TOKEN}
Content-Type: application/json

{
  "language": "python",
  "code": "print(sum(range(101)))",
  "timeoutMs": 10000
}
```

### Result handling

| Orchestrator outcome | Agent behavior |
|---|---|
| HTTP 200, exit 0 | Summarize stdout; post complete code and output. |
| HTTP 200, nonzero exit | Explain that code ran but failed; post stderr and exit code. |
| HTTP 200, timed out | Say execution exceeded the limit; do not silently rerun. |
| HTTP 400 | Treat as agent/tool argument defect and correct once if safe. |
| HTTP 401 | Report tool configuration failure; never expose the token. |
| HTTP 500/connect error | Report sandbox unavailable; code did not run. |

Cap stdout and stderr included in the next LLM context to 16 KiB each. Attach or
post larger output separately. Never read tool output aloud verbatim beyond a
short result.

### Existing isolation relied upon

The current orchestrator already provides:

- A fresh container for every request.
- No network access.
- Read-only root filesystem.
- Writable size-limited `/tmp`.
- Dropped Linux capabilities and `no-new-privileges`.
- 512 MiB memory, 1 CPU, 64 processes by default.
- No swap beyond the memory limit.
- 10-second default and 20-second maximum execution time.
- Separate infrastructure failures from executed-code failures.

Production must set `AUTH_TOKEN`; unauthenticated `/execute` is local
development only. The orchestrator must not be exposed to the public internet.

## 9. Agent Tool State Machine

```mermaid
stateDiagram-v2
    [*] --> Listening
    Listening --> Transcribing: utterance ends
    Transcribing --> Thinking: transcript accepted
    Thinking --> Speaking: direct answer
    Thinking --> ToolPending: execute_code selected
    ToolPending --> ToolRunning: policy allows
    ToolPending --> AwaitingConfirmation: ambiguous or repeated execution
    AwaitingConfirmation --> ToolRunning: user confirms
    AwaitingConfirmation --> Listening: user declines or timeout
    ToolRunning --> Thinking: structured result
    Thinking --> Speaking
    Speaking --> Listening: playback completes
    Speaking --> Listening: user interrupts
```

Only one tool execution may be active per voice session. Additional requests
are queued with an audible acknowledgement or rejected as busy.

## 10. Security and Privacy

### Discord permissions

Request only the permissions needed to:

- View and send messages in the configured text channel.
- Connect and speak in the configured voice channel.
- Use application commands.

Do not request administrator permission.

### Consent

- Post a visible message whenever listening starts.
- Announce listening state in voice.
- Provide `/stop` and `/leave` to every participant, not only administrators.
- Ignore users who opt out during the session.
- Do not retain raw audio after transcription.
- Make transcript retention disabled by default and explicit if later added.

### Secrets

- Keep Discord, orchestrator, and model tokens in environment variables or a
  secret store.
- Never place secrets in LLM context.
- The LLM produces only tool arguments; application code supplies endpoint and
  authentication values.
- Redact known secret patterns from transcripts, generated code, and outputs
  before sending them to the LLM or Discord.

### Abuse controls

- Rate-limit activations per user and executions per guild.
- Enforce maximum code length before calling the orchestrator.
- Reject obfuscated or clearly abusive requests at the agent policy layer even
  though the sandbox is isolated.
- Log request IDs, user IDs, language, duration, exit status, and byte counts,
  but not source code or raw transcripts by default.

## 11. Internal Interfaces

### AI runtime transcription endpoint

```http
POST /v1/transcriptions
Content-Type: audio/wav
X-Session-ID: <session-id>
X-Discord-User-ID: <user-id>
```

```json
{
  "text": "run Python to calculate the first twenty Fibonacci numbers",
  "language": "en",
  "confidence": 0.94,
  "durationMs": 3180
}
```

Reject low-confidence activation phrases rather than executing uncertain code.

### Local LLM endpoint

Use an OpenAI-compatible chat-completions interface with structured tools. This
keeps the model backend replaceable without changing Discord or tool code.

### TTS endpoint

```http
POST /v1/speech
Content-Type: application/json

{ "text": "The result is five thousand fifty.", "voice": "default" }
```

Return streamable PCM or Opus audio. Cache common acknowledgements such as
"I'll run that" to reduce perceived latency.

## 12. Proposed Voice-Agent Repository

```text
voice-agent/
  apps/
    discord-bot/
      src/
        commands/
        voice/
        sessions/
        agent/
        tools/execute-code.ts
        orchestrator/client.ts
        index.ts
    ai-runtime/
      app/
        transcribe.py
        models.py
        api.py
  packages/
    contracts/
      src/index.ts
    config/
  tests/
    fixtures/audio/
    integration/
  docker-compose.yml
  .env.example
  README.md
```

The orchestrator remains independently deployable and owns all sandbox logic.
Do not copy Docker execution code into the voice agent.

## 13. Configuration

```dotenv
DISCORD_TOKEN=
DISCORD_CLIENT_ID=
DISCORD_GUILD_ID=

ORCHESTRATOR_BASE_URL=http://127.0.0.1:8090
ORCHESTRATOR_API_TOKEN=

AI_RUNTIME_BASE_URL=http://127.0.0.1:8100
LLM_BASE_URL=http://127.0.0.1:8080/v1
LLM_MODEL=
TTS_BASE_URL=http://127.0.0.1:8101

MAX_SESSION_MINUTES=120
IDLE_SESSION_MINUTES=20
MAX_CODE_BYTES=32768
MAX_TOOL_CALLS_PER_TURN=2
MAX_EXECUTIONS_PER_USER_PER_HOUR=30
TRANSCRIPT_RETENTION=none
LOG_LEVEL=info
```

## 14. Delivery Plan

### Phase 0: executor proof, 1 day

- Start the existing orchestrator and runner images.
- Set and verify `AUTH_TOKEN`.
- Call `/health` and run one snippet in every supported language.
- Verify timeout, nonzero exit, and infrastructure-failure handling.
- Confirm no container survives a timed-out request.

**Exit criterion:** a typed TypeScript client can classify every documented
orchestrator response correctly.

### Phase 1: text-only agent and tool, 2-3 days

- Create the Discord application and slash commands.
- Implement text conversation in a single development guild.
- Connect the local LLM with only the `execute_code` schema.
- Post code before execution and structured results afterward.
- Add rate limits, output caps, audit metadata, and `/forget`.

**Exit criterion:** ten representative text requests either answer directly or
execute exactly once with correct success/failure reporting.

### Phase 2: one-user voice loop, 3-5 days

- Join and leave voice channels.
- Receive one user's audio, decode, segment, and transcribe it.
- Send transcripts into the working text agent.
- Synthesize and play short responses.
- Stop playback when the user begins speaking.

**Exit criterion:** twenty spoken requests complete with at least 90% correct
activation and a median first-audio response under 3 seconds after transcription
on short direct answers.

### Phase 3: multi-user session, 3-5 days

- Subscribe separately to every consenting participant.
- Attribute transcripts using Discord identity.
- Handle overlapping speech and per-user activation windows.
- Add shared channel memory and inactivity cleanup.
- Add visible listening state and per-user opt-out.

**Exit criterion:** three users can converse for 20 minutes without speaker
misattribution causing a tool execution.

### Phase 4: reliability and packaging, 3-5 days

- Add reconnection after Discord voice or model-service interruption.
- Add health/readiness checks for every local dependency.
- Add end-to-end traces and latency metrics.
- Add Docker Compose for non-GPU services and documented GPU runtime startup.
- Add graceful shutdown that leaves voice and cancels active turns.
- Run an hour-long soak test.

**Exit criterion:** the bot recovers from each dependency restarting and leaves
no orphaned voice connections, requests, or sandbox containers.

## 15. Test Plan

### Unit tests

- Activation phrase and follow-up-window behavior.
- Tool schema validation and code-size limits.
- Orchestrator response classification.
- Secret redaction.
- Spoken-summary length enforcement.
- Session expiry and transcript deletion.
- Permission and confirmation decisions.

### Integration tests

- Successful execution for Python, JavaScript, TypeScript, and Bash.
- Syntax/runtime errors return normal tool results, not infrastructure errors.
- Infinite loop returns `timedOut=true` and no orphan container.
- Orchestrator offline produces "tool unavailable" and no claim of execution.
- Invalid bearer token is treated as configuration failure.
- LLM malformed tool arguments never reach `/execute`.
- User interruption cancels TTS playback.
- A second simultaneous tool request is queued or rejected deterministically.

### Audio fixtures

Keep consented synthetic or developer-recorded samples for:

- Quiet and noisy speech.
- Different microphones and accents.
- Overlapping speakers.
- Activation phrase false positives.
- Code terms such as "stdout", "TypeScript", and variable names.

### End-to-end scenarios

1. Ask a normal factual question without using a tool.
2. Ask for a calculation that should use Python.
3. Ask for invalid code and discuss the error.
4. Ask for an infinite loop and observe timeout handling.
5. Interrupt the bot while it is speaking.
6. Stop listening and verify subsequent audio is not processed.
7. Restart the orchestrator during a request and verify honest failure output.

## 16. Metrics

Track locally without retaining conversation content:

- Audio duration and transcription latency.
- Activation accepted/rejected counts.
- LLM first-token and completion latency.
- Tool-call count, duration, language, timeout, and exit status.
- TTS generation time and time to first played audio.
- End-to-end time from utterance end to bot speech.
- User interruption rate.
- Discord reconnect count.
- Session and error counts.

Initial targets:

| Metric | Target |
|---|---:|
| Direct-answer response begins | under 3 seconds after utterance end |
| Tool acknowledgement begins | under 2 seconds |
| Code result spoken after tool completes | under 2 additional seconds |
| False tool execution | zero in acceptance suite |
| Voice-session recovery | under 10 seconds |
| Orphan sandbox containers | zero |

## 17. Primary Risks and Mitigations

### Voice receive reliability

Discord audio receive is supported by the selected voice library but requires
careful stream lifecycle and reconnection handling. Keep voice transport behind
an adapter and test reconnects before adding product features.

### Latency

Running speech recognition and an LLM on one 16 GiB GPU can create contention.
Start with smaller models, serialize heavy inference, use CPU TTS, and benchmark
the complete loop rather than individual model throughput.

### Hallucinated execution

The bot may describe a result without running code. Require tool-result IDs in
the internal response path and reject any "executed" wording when no result ID
exists.

### Unsafe code requests

The sandbox is strong but not a reason to accept every request. Keep the
orchestrator private, authenticated, resource-limited, and independently
patched. Add Kata later as defense in depth, not as a prerequisite for the MVP.

### Privacy

Voice feels more invasive than text. Make listening visible, scoped, pausable,
and ephemeral. A trustworthy stop behavior is part of the core product.

## 18. Final MVP Acceptance Checklist

- [ ] The bot requests no Discord administrator permission.
- [ ] Every participant can see and hear when listening begins.
- [ ] `/stop` prevents all subsequent transcription immediately.
- [ ] Raw audio is discarded after each utterance.
- [ ] The local LLM can respond without a tool.
- [ ] The LLM can call only `execute_code`.
- [ ] Tool arguments are validated outside the LLM.
- [ ] The orchestrator requires bearer authentication.
- [ ] User code cannot access the network or bot host.
- [ ] Success, code failure, timeout, auth failure, and outage are distinct.
- [ ] Long code and output are posted as text, not read aloud.
- [ ] Playback can be interrupted by a participant.
- [ ] Session memory disappears on `/forget`, `/leave`, or idle expiry.
- [ ] Tests cover all four supported languages.
- [ ] No sandbox container remains after success, failure, or timeout.
- [ ] One-hour multi-user voice soak test passes.

## 19. First Implementation Slice

Do not start with voice. Build the narrow vertical path that proves the agent
boundary first:

1. Start the orchestrator with authentication.
2. Create a typed `OrchestratorClient` in the new TypeScript service.
3. Register only the `execute_code` tool with the local LLM.
4. Accept a text prompt from a CLI.
5. Print the generated code, orchestrator result, and final response.
6. Test success, runtime failure, timeout, and orchestrator outage.

Once that path is reliable, Discord text is a transport change; voice then adds
audio input and output around an already-tested agent/tool core.
