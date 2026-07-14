# Discord Visual Output Plan

## Decision

Discord voice channels expose a **Video** permission. In the API this is
`PermissionFlagsBits.Stream` (`1 << 9`), documented as allowing a member to Go
Live. Granting it to Mac is harmless and would be required if Discord supported
bot video, but a permission only authorizes a capability; it does not provide a
media transport implementation.

Discord currently blocks video publication from bot tokens and does not provide
a supported bot API for enabling a camera, starting Go Live, or transmitting a
screen-share video stream. `@discordjs/voice` supports sending and receiving
audio. It exposes users' video SSRC metadata and Discord exposes `self_video`
and `self_stream` voice-state fields, but neither API lets a bot publish video.

An unofficial video transport exists, but its own documentation says it does
not work with bot tokens. It requires a user token through a self-bot client and
warns that the account may be permanently banned. It is therefore not an
acceptable implementation path for Mac.

Do not build against undocumented user-account or private gateway protocols.
Those approaches violate Discord's account automation rules, are fragile, and
would need to track Discord's end-to-end encrypted media protocol.

Mac can still show visual output through two supported surfaces:

1. **Message media (first release):** post images, animated images, and short
   video files in the session's linked text channel.
2. **Discord Activity (live release):** run a web canvas inside Discord using
   the Embedded App SDK. Users launch the Activity in the voice channel and see
   live visual state while continuing to talk with Mac.

## Product Scope

### Visual media MVP

Add a `/show` command and a `create_visual` agent tool. Supported outputs:

- Charts and plots from sandbox data.
- Mermaid or Graphviz diagrams rendered to PNG.
- Syntax-highlighted code images when voice alone is insufficient.
- Web-page screenshots from approved URLs.
- Generated slides or status boards.
- Short MP4 demonstrations assembled from generated frames.

The bot posts the result as a Discord attachment and gives a brief spoken
acknowledgement. It must use the interaction or channel attachment-size limit
rather than assuming a fixed Discord upload limit.

### Live canvas

Build a Discord Activity named **Mac Canvas**. It is a hosted web application
rendered in a Discord iframe on desktop, web, iOS, and Android. It is not the
bot's camera feed and does not automatically open for participants.

The canvas can display:

- Live charts, diagrams, and calculation steps.
- Code and sandbox output.
- Search sources and images with attribution.
- A shared whiteboard or presentation state.
- Optional generated animation or video playback.

## User Experience

### Message media

```text
User: Mac, show a chart of the last five Node.js releases.
Mac: I posted the release chart in the channel.
```

The same flow is available explicitly as:

```text
/show prompt:<description> format:<image|video|diagram>
```

### Live canvas

1. A user launches Mac Canvas from the voice channel's Activity picker or a
   launch link posted by the bot.
2. The Activity joins a guild/channel-scoped canvas session.
3. Voice requests update that canvas through the bot backend.
4. Every connected Activity client receives the update over a WebSocket or
   Server-Sent Events connection.
5. `/visual stop` closes the server-side session and deletes transient assets.

## Architecture

```mermaid
flowchart LR
    U[Voice user] --> B[Discord bot]
    B --> A[Conversation agent]
    A --> T[create_visual tool]
    T --> S[Sandbox renderer]
    S --> M[PNG GIF or MP4]
    M --> C[Linked text channel]
    T --> H[Visual session hub]
    H --> W[Mac Canvas Activity]
    W --> D[Discord iframe]
```

### Components

- `VisualTool`: validates a structured render request and invokes only approved
  renderers.
- `VisualArtifact`: contains MIME type, dimensions, byte length, description,
  and either bytes or a short-lived asset URL.
- `VisualSessionHub`: maps guild and voice channel IDs to current canvas state
  and broadcasts updates.
- `Mac Canvas`: a separate frontend using `@discord/embedded-app-sdk`.
- `AssetStore`: temporary local or object storage with expiry and randomized
  identifiers. Never expose host paths.

Suggested contract:

```typescript
type VisualRequest = {
  kind: "chart" | "diagram" | "code" | "screenshot" | "slides" | "video";
  title?: string;
  specification: unknown;
  output: "png" | "gif" | "mp4";
};

type VisualArtifact = {
  name: string;
  contentType: "image/png" | "image/gif" | "video/mp4";
  bytes: Buffer;
  description: string;
};
```

## Delivery Phases

### Phase 1: attachment foundation

- Add `VisualArtifact` support to `AgentResponse` and Discord response sending.
- Read Discord's attachment limit from the interaction when available.
- Reject oversized output before upload and report a concise fallback.
- Add `/show` with `prompt` and optional `format` arguments.
- Keep visual generation disabled in ordinary turns unless the user says
  "show", "draw", "plot", "visualize", or explicitly uses `/show`.

### Phase 2: safe renderers

- Add chart rendering from structured JSON data.
- Add Mermaid or Graphviz diagram rendering.
- Add syntax-highlighted code rendering.
- Add approved-URL screenshots in an isolated browser process.
- Add MP4 composition with strict duration, resolution, frame-rate, CPU, and
  output-size limits.

### Phase 3: Activity prototype

- Create a separate Activity frontend and register its URL mapping in the
  Discord Developer Portal.
- Authenticate Activity users with the Embedded App SDK.
- Scope each canvas to the current guild, channel, and Activity instance.
- Implement responsive focused, grid, and picture-in-picture layouts.
- Display placeholder, loading, error, and disconnected states.

### Phase 4: live voice integration

- Add `/visual start`, `/visual status`, and `/visual stop`.
- Post an Activity launch link when a visual session starts.
- Let voice-agent tool results update the active canvas.
- Broadcast revisions with monotonically increasing sequence numbers so stale
  updates cannot overwrite newer output.
- Expire inactive sessions and assets automatically.

## Safety and Limits

- Permit only structured renderer inputs; do not expose a host shell.
- Run screenshot and media rendering in the existing sandbox boundary or an
  equally isolated worker with network allowlists.
- Block local, private, and metadata-service addresses in screenshot URLs.
- Enforce MIME sniffing, pixel count, duration, frame rate, byte size, and
  execution time limits.
- Do not render or redistribute copyrighted, private, or unsafe material merely
  because the user asks to "show anything."
- Do not persist voice audio or visual session content by default.
- Include source links and attribution for web-derived visuals.

## Validation

- Unit-test visual intent routing and structured tool validation.
- Test attachment size handling with limits below and above artifact size.
- Test renderer timeout, malformed output, and MIME mismatch behavior.
- Test session isolation across guilds and channels.
- Test Activity reconnect and stale-update rejection.
- Verify Activity layouts on desktop, web, iOS, and Android.
- Confirm `/leave`, `/visual stop`, and process shutdown remove transient state.

## Acceptance Criteria

Phase 1 is complete when a user can ask Mac to create a chart or diagram, see a
valid inline Discord attachment in the linked text channel, and hear a concise
confirmation without affecting normal voice turns.

The live release is complete when users can launch Mac Canvas in a voice
channel, watch voice-requested visuals update within two seconds, reconnect
without losing the current canvas, and end the session with all transient state
removed.