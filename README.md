# Discord Voice Agent

Initial development follows [discord-voice-agent-plan.md](discord-voice-agent-plan.md). The current slice is a typed client for the existing Sandbox Orchestrator; it validates requests and keeps successful execution, user-code failure, timeout, authentication failure, bad arguments, and infrastructure outage distinct.

## Prerequisites

- Node.js 22.6 or newer
- The sibling `sandbox-orchestrator` repository and its runner images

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
NVIDIA_NIM_MODEL=google/gemma-4-31b-it
```

With the Sandbox Orchestrator running, send a text prompt through NVIDIA NIM:

```bash
npm run cli -- chat --prompt "Use Python to calculate the first 20 Fibonacci numbers and their sum."
```

The agent exposes only `execute_code`, validates the generated arguments outside the model, prints generated code and complete sandbox output locally, and limits each stdout/stderr value returned to the model to 16 KiB.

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
- `/status` checks the bot configuration and live sandbox health.
- `/reset` clears the channel's in-memory state.

The bot requests only View Channels, Send Messages, Attach Files, Connect, and Speak. It does not require Administrator or privileged Gateway intents. The current text slice uses only the standard Guilds intent; voice state access will be enabled when the voice transport is implemented.

Run the classification tests without a live orchestrator:

```bash
npm test
```

The next slice adds voice join/leave and session state around this tested Discord text transport.