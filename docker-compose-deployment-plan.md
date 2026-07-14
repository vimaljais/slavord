# Single-Compose Deployment Plan

## Goal

Run Mac and all required local services from one root `compose.yaml` with one
documented command:

```bash
docker compose up --build -d --wait
```

The stack must be reproducible on a fresh machine, keep credentials outside
images, preserve AMD GPU acceleration where the host supports it, build the
sandbox runner images automatically, and expose no internal service ports by
default.

## Current Constraints

- The application spans three sibling repositories:
  - `slavord` contains the Discord bot and AI runtime.
  - `sandbox-orchestrator` contains the code-execution service and runners.
  - `blob-store` optionally persists generated artifacts.
- The live AI runtime uses a custom PyTorch
  `2.9.1+rocm7.2.1.gitff65f5bc` installation through a `.pth` reference to a
  different project. That is not portable into an image.
- This WSL host exposes `/dev/dxg`, not `/dev/kfd` or `/dev/dri/renderD*`.
- The floating `rocm/pytorch:latest` image pulls more than 10 GB and is not an
  acceptable default base.
- The sandbox orchestrator talks to the host Docker daemon through
  `/var/run/docker.sock` and creates sibling runner containers.
- Temporary sandbox input/output directories currently use paths from the
  orchestrator filesystem. Those paths must be translated to host paths before
  the host daemon can bind-mount them into sibling containers.
- The orchestrator expects runner image tags
  `sandbox-runner-python:latest`, `sandbox-runner-node:latest`, and
  `sandbox-runner-bash:latest` to exist before execution.
- The bot needs outbound Discord gateway, Discord voice UDP, NVIDIA NIM, and
  Tavily access. It needs no inbound host port.

## Target Topology

```mermaid
flowchart LR
    Discord[Discord Gateway and Voice] <--> Bot[bot]
    Bot --> AI[ai-runtime]
    Bot --> Orch[sandbox-orchestrator]
    Orch --> Blob[blob-store]
    Orch --> Socket[Host or rootless Docker socket]
    Socket --> Py[sandbox-runner-python]
    Socket --> Node[sandbox-runner-node]
    Socket --> Bash[sandbox-runner-bash]
    AI --> GPU[AMD GPU device]
    Blob --> Volume[(blob-data)]
    AI --> Models[(model-cache)]
```

Long-running services:

| Service | Role | Host exposure |
| --- | --- | --- |
| `bot` | Discord gateway, agent, voice orchestration | None |
| `ai-runtime-wsl` or `ai-runtime-linux` | VAD, wake STT, full STT, Kokoro TTS | None |
| `sandbox-orchestrator` | Resource-limited code execution | None |
| `blob-store` | Optional output artifacts | Configurable download port only |

Build/init services:

| Service | Role |
| --- | --- |
| `discord-register` | Idempotently registers guild commands before bot startup |
| `runner-python` | Builds the exact Python runner image and exits successfully |
| `runner-node` | Builds the exact Node/TypeScript runner image and exits |
| `runner-bash` | Builds the exact Bash runner image and exits |

The runner services are normal Compose services with fixed image names and a
`/bin/true` command. This makes `docker compose up --build` build all runner
images without requiring a separate shell script. The orchestrator depends on
their successful completion.

## Repository Layout

Keep `compose.yaml` in `slavord` and use configurable sibling build contexts:

```dotenv
SANDBOX_ORCHESTRATOR_CONTEXT=../sandbox-orchestrator
BLOB_STORE_CONTEXT=../blob-store
```

This is the smallest initial change and works with the current checkout. The
Compose file should fail early with a clear setup check if either context is
missing. A later release can pin these repositories as Git submodules or move
them into a monorepo; do not copy their source into `slavord` and create three
diverging implementations.

## Compose Profiles

Use one Compose file with mutually exclusive AI profiles:

- `wsl-rocm`: current machine, passes `/dev/dxg`, installs the pinned
  WSL-compatible ROCm PyTorch build, and mounts the matching host ROCm
  userspace read-only.
- `linux-rocm`: native Linux, passes `/dev/kfd` and `/dev/dri`, plus the
  `video` and `render` groups.
- `cpu`: development and CI fallback with CPU Whisper. It is not the normal
  voice deployment because full transcription will be slower.

Each AI service must have the network alias `ai-runtime`. The bot always uses
`AI_RUNTIME_BASE_URL=http://ai-runtime:8100`, so no application configuration
changes across profiles. A startup script waits on that URL rather than using a
hard `depends_on` reference to one profile-specific service.

The generated `.env` sets exactly one default:

```dotenv
COMPOSE_PROFILES=wsl-rocm
```

Native Linux and CI users change only that value. Compose validation must reject
starting more than one AI profile at once because duplicate `ai-runtime` aliases
would make routing nondeterministic.

## Images

### Bot image

Add `Dockerfile` at the repository root:

1. Use a pinned Node 22 Debian slim digest. Debian is safer than Alpine here
   because `sodium-native` and Discord voice dependencies use native binaries.
2. Copy `package.json` and `package-lock.json` first.
3. Run `npm ci` with BuildKit npm cache mounts.
4. Copy only `src`, `tsconfig.json`, and required package metadata.
5. Keep `tsx` available initially because TypeScript is configured with
   `noEmit` and `.ts` import extensions. A later optimization can introduce a
   production emit configuration and remove development dependencies.
6. Run as a dedicated non-root UID.
7. Add a small init such as `tini` or Compose `init: true` for clean signal
   handling.

Do not copy `.env`, tests, local virtual environments, model caches, Git data,
or `.runtime` into the image.

### AI runtime images

Add `apps/ai-runtime/Dockerfile` with named targets rather than separate files:

- `base`: pinned Python 3.12 slim, system audio libraries, application
  dependencies, and non-root runtime user.
- `cpu`: pinned CPU PyTorch wheels.
- `wsl-rocm`: the exact tested ROCm 7.2.1 PyTorch wheel/index with the host's
  matching ROCm 7.2.4 userspace and WSL DXCore bridge mounted read-only.
- `linux-rocm`: a pinned minimal ROCm runtime version, not
  `rocm/pytorch:latest`.

AMD publishes the currently working PyTorch and Triton wheels under its pinned
ROCm 7.2.1 manylinux repository. Install those URLs directly with a BuildKit pip
cache; do not copy packages from `/home/mini/projects/job-ops/gpu/.venv` into
the image. The validated WSL smoke image is 4.21 GiB. Mounting
`/opt/rocm-7.2.4` from WSL read-only avoids roughly 10 GiB of duplicate MIOpen,
RCCL, hipBLASLt, and solver libraries that this PyTorch wheel links eagerly.
The host and image versions are therefore an explicit compatibility contract,
not independently upgradable components.

Use BuildKit cache mounts for pip and Hugging Face downloads. Do not bake model
weights into the normal image: mount `model-cache` at `/models/huggingface` and
set `HF_HOME` there. This keeps image rebuilds small and preserves downloaded
weights. Offer an explicit `models-prefetch` profile for offline deployment,
but keep first-run download automatic for normal setup.

After the English-only migration is approved, default to the benchmark winner
from `english-only-voice-plan.md`; likely `whisper-tiny.en` plus
`whisper-small.en`. Smaller English checkpoints are the largest available image,
startup, and VRAM optimization.

### Go service images

Reuse the sibling repositories' multi-stage Dockerfiles, but pin base image
digests. The orchestrator final image needs only its static binary and Docker
CLI. Blob-store should retain its distroless static final image.

### Runner images

Build from the existing runner Dockerfiles with explicit stable tags. Add OCI
labels containing the source revision. Keep sandbox runtime images separate
from application images so changes to Mac do not rebuild 424 MB of Python data
science dependencies.

## Networking

Create two networks:

- `backend`: internal network for bot, AI runtime, orchestrator, and blob-store.
- `public-egress`: ordinary bridge network attached only to services that need
  internet access.

Rules:

- `ai-runtime`, orchestrator, and blob-store publish no host ports.
- `bot` has outbound internet and `backend` access.
- AI runtime needs model downloads on first start. After the model cache is
  warm, an `offline` override profile can remove internet access and set
  `HF_HUB_OFFLINE=1`.
- Sandbox runner containers continue to use `--network=none`; they never join
  either Compose network.
- Publish blob-store only when artifact URLs must be opened outside the stack.
  Bind to `127.0.0.1:8091` by default. For remote Discord users, require an
  explicit HTTPS `BLOB_PUBLIC_BASE_URL` rather than advertising localhost.

## Configuration and Secrets

Use one untracked `.env` for setup simplicity and a committed
`.env.compose.example` grouped by service. Compose should map values explicitly
instead of passing the entire host environment into every container.

Required secrets:

- `DISCORD_TOKEN`
- `DISCORD_CLIENT_ID`
- `DISCORD_GUILD_ID`
- `NVIDIA_API_KEY`
- `TAVILY_API_KEY` when web search is enabled
- one generated shared token for bot-to-orchestrator authentication
- one generated shared token for orchestrator-to-blob-store uploads

Add `_FILE` support to the Node and Go configuration layers in a later
hardening step so production can use Compose secrets. For local deployment,
`.env` remains acceptable if permissions are set to `0600`, ignored by Git,
and never copied into images or logs.

Internal URLs in Compose:

```dotenv
AI_RUNTIME_BASE_URL=http://ai-runtime:8100
TTS_BASE_URL=http://ai-runtime:8100
ORCHESTRATOR_BASE_URL=http://sandbox-orchestrator:8090
BLOB_STORE_BASE_URL=http://blob-store:8091
```

## Sandbox Path Mapping

Containerizing the orchestrator requires a code change before Compose is safe:

1. Add `SANDBOX_STAGING_CONTAINER_DIR`, default `/var/lib/sandbox-staging`.
2. Add `SANDBOX_STAGING_HOST_DIR`, an absolute host path generated during
   setup, for example `/home/user/mac/.runtime/sandbox-staging`.
3. Bind the host directory into the orchestrator at the container directory.
4. Create temporary input/output directories under the container directory.
5. When constructing `docker create -v`, translate the container prefix to the
   configured host prefix.
6. Resolve and validate both paths at startup. Reject empty, relative, root, or
   overlapping unsafe paths.
7. Test spaces, symlinks, cleanup after success/failure/timeout, and permission
   behavior for runner UID 10001.

The current `os.MkdirTemp("", ...)` path must not be passed directly to the
host daemon from a container. A named volume alone does not solve this because
the orchestrator currently supplies bind-mount paths to sibling containers.

## GPU Handling

### WSL ROCm profile

- Pass `/dev/dxg:/dev/dxg`.
- Set `HSA_ENABLE_DXG_DETECTION=1`.
- Use the tested ROCm 7.2.1 userspace and PyTorch combination.
- Run a lightweight startup probe that verifies `torch.cuda.is_available()`
  and logs the detected device before loading model weights.
- Fail the health check rather than silently falling back to CPU.

### Native Linux ROCm profile

- Pass `/dev/kfd` and `/dev/dri`.
- Add host `video` and `render` groups by numeric GID from `.env`.
- Set only the minimum ROCm environment needed for the selected GPU.
- Do not use `privileged: true`.

### Feasibility gate

Build a small `gpu-smoke` target before the full AI image. It should import
PyTorch, allocate a tensor on the GPU, perform one operation, and exit. This
prevents downloading models into an image that cannot access the device.

## Health and Startup Ordering

Health checks:

- `ai-runtime`: existing `/health`, extended to report wake model, TTS model,
  and GPU readiness. Use a generous startup period for initial model download.
- `sandbox-orchestrator`: `/health` plus a startup check that required runner
  images exist and the Docker daemon is reachable.
- `blob-store`: `/health` and writable data directory check.
- `bot`: add internal `/healthz` reporting process liveness, Discord ready
  state, AI runtime health, and voice-session state without exposing secrets.

Startup sequence:

1. Build runner and application images.
2. Start blob-store.
3. Start orchestrator after runner init services complete and blob-store is
   healthy.
4. Start the selected AI runtime and wait for model readiness.
5. Run `discord-register` idempotently.
6. Start bot after command registration; its entrypoint waits for AI and
   orchestrator health with a bounded timeout.

Use `restart: unless-stopped` only for long-running services. Init services use
`restart: "no"`. Avoid restart loops for configuration errors by validating all
required variables in entrypoint scripts before starting processes.

## Persistence

Named volumes:

- `model-cache`: Whisper and Kokoro model files.
- `blob-data`: generated artifact bytes and metadata.

Bind-mounted runtime directory:

- `.runtime/sandbox-staging`: short-lived sandbox inputs/outputs shared with
  the host Docker daemon. Add a startup cleanup for directories older than the
  maximum execution timeout plus a safety margin.

Conversation memory remains intentionally in-process and disappears when the
bot restarts. Do not add a volume for it unless durable user memory is designed
and approved separately.

## Security Baseline

Apply to bot, AI runtime, and blob-store where compatible:

- Non-root user.
- `read_only: true`.
- `tmpfs` for `/tmp` with bounded size.
- `cap_drop: [ALL]`.
- `security_opt: [no-new-privileges:true]`.
- Explicit memory and CPU limits appropriate for the host.
- JSON log rotation using `max-size` and `max-file`.

The orchestrator is exceptional because the Docker socket grants daemon-level
control. Mitigations:

- Mount the socket only into the orchestrator.
- Never expose the orchestrator port on the host.
- Require a strong bearer token even on the internal network.
- Prefer a dedicated rootless Docker daemon for sandbox workloads.
- Consider a tightly configured Docker socket proxy only after verifying all
  required create/start/inspect/kill/remove operations; a proxy is not useful
  if configured to allow every Docker API endpoint.
- Use Kata when installed and registered; this host currently has only `runc`.
- Preserve runner controls: no network, read-only root, hard memory plus equal
  memory-swap limit, CPU and PID limits, no capabilities, no-new-privileges,
  and bounded tmpfs.

Do not run the full stack with `privileged: true` or mount the Docker socket
into the bot or AI runtime.

## Developer Experience

Add these commands to the root package scripts or a small `Makefile`:

```text
setup       validate Docker, profile, paths, secrets, and GPU device
up          docker compose up --build -d --wait
down        docker compose down
logs        docker compose logs -f bot ai-runtime sandbox-orchestrator
status      docker compose ps
test-stack  run health and one sandbox smoke request
clean       remove containers, never volumes by default
purge       explicitly remove model/blob volumes after confirmation
```

The primary README path should remain three commands:

```bash
cp .env.compose.example .env
# Fill required credentials and choose COMPOSE_PROFILES.
docker compose up --build -d --wait
```

Then run `/join` in Discord. Command registration is automatic.

`docker compose down` must preserve model and blob volumes. Destructive cleanup
must require an explicit `down --volumes` or `purge` command.

## Implementation Phases

### Phase 1: Reproducible images

- Add root and AI multi-target Dockerfiles.
- Add `.dockerignore` files.
- Pin Node, Python, Go, Docker CLI, ROCm/PyTorch, and system package versions.
- Add GPU smoke targets and verify WSL/native Linux profiles independently.
- Record image sizes and cold/warm startup times.

### Phase 2: Compose core

- Add the single `compose.yaml`, anchors, profiles, networks, volumes, health
  checks, resource limits, and log rotation.
- Add runner init services with exact image tags.
- Add automatic command registration.
- Verify `docker compose config` for every profile.

### Phase 3: Orchestrator container correctness

- Implement and test staging host/container path translation.
- Add Docker daemon and runner-image readiness checks.
- Validate code success, failure, timeout, OOM, and artifact output through the
  containerized orchestrator.

### Phase 4: Setup and secrets

- Add `.env.compose.example` and a non-secret preflight script.
- Validate required values without printing them.
- Add `_FILE` secret support and Compose secrets for production mode.
- Document rootless Docker and Kata as hardening options.

### Phase 5: End-to-end validation

- Cold start with empty model cache.
- Warm restart with no model downloads.
- Discord command registration and bot readiness.
- CPU VAD rejection without GPU STT.
- English wake request, follow-up request, TTS, interruption, and `/forget`.
- Tavily search and NVIDIA NIM response.
- Python, JavaScript, TypeScript, and Bash sandbox executions.
- Artifact upload/download when blob-store exposure is enabled.
- Graceful shutdown with no orphan runner containers or stale staging data.

## Acceptance Criteria

- A fresh supported host reaches healthy state with one Compose up command
  after `.env` is configured.
- Repeated up/down cycles do not redownload models or lose blob data.
- Only an explicitly enabled blob download port appears in `docker compose ps`.
- The bot, AI runtime, and data services do not run privileged.
- Only orchestrator can access the Docker socket.
- GPU profile fails clearly if its required device or PyTorch build is absent.
- Warm startup reaches bot readiness within 60 seconds; cold model download is
  separately measured and documented.
- All existing unit tests pass in image builds.
- End-to-end voice and tool flows pass from Discord.
- Sandbox limits and `--network=none` are verified from inside a runner.
- `docker compose down` leaves no running or orphan sandbox containers.
- Image sizes and service RSS/VRAM are recorded, with no floating `latest`
  application or ROCm base image tags in the released configuration.

## Recommended First Delivery

Implement WSL ROCm plus CPU profiles first because they cover this machine and
CI. Keep blob-store enabled but bound to localhost. Use the current
multilingual models for the first containerization checkpoint so deployment
and English-only model changes can be measured independently. Once Compose is
stable, apply the English-only model optimization as a separate commit and
compare image size, startup, RSS, VRAM, wake recall, and transcription latency.