import { Buffer } from "node:buffer";

export const EXECUTE_CODE_LANGUAGES = [
  "python",
  "javascript",
  "typescript",
  "bash",
] as const;

export type ExecuteCodeLanguage = (typeof EXECUTE_CODE_LANGUAGES)[number];

export type ExecuteCodeRequest = {
  language: ExecuteCodeLanguage;
  code: string;
  timeoutMs?: number;
};

export type Artifact = {
  name: string;
  url: string;
  contentType: string;
  sizeBytes: number;
};

type ExecutionDetails = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  artifacts: Artifact[];
};

export type ExecuteCodeOutcome =
  | ({ kind: "success" } & ExecutionDetails)
  | ({ kind: "code_failure" } & ExecutionDetails)
  | ({ kind: "timeout" } & ExecutionDetails)
  | { kind: "bad_request"; message: string }
  | { kind: "auth_failure"; message: string }
  | { kind: "unavailable"; message: string };

export type OrchestratorClientOptions = {
  baseUrl?: string;
  apiToken?: string;
  maxCodeBytes?: number;
  fetch?: typeof globalThis.fetch;
};

export type HealthOutcome =
  | { ok: true; timestamp: string }
  | { ok: false; message: string };

const DEFAULT_BASE_URL = "http://127.0.0.1:8090";
const DEFAULT_MAX_CODE_BYTES = 32_768;

export class OrchestratorClient {
  readonly #baseUrl: string;
  readonly #apiToken: string | undefined;
  readonly #maxCodeBytes: number;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: OrchestratorClientOptions = {}) {
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.#apiToken = options.apiToken;
    this.#maxCodeBytes = options.maxCodeBytes ?? DEFAULT_MAX_CODE_BYTES;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async health(): Promise<HealthOutcome> {
    try {
      const response = await this.#fetch(`${this.#baseUrl}/health`, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return { ok: false, message: `Health check returned HTTP ${response.status}.` };
      }
      const payload = (await response.json()) as Record<string, unknown>;
      if (payload.status !== "ok" || typeof payload.timestamp !== "string") {
        return { ok: false, message: "Health check returned an invalid response." };
      }
      return { ok: true, timestamp: payload.timestamp };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Sandbox unavailable.",
      };
    }
  }

  async execute(request: ExecuteCodeRequest, signal?: AbortSignal): Promise<ExecuteCodeOutcome> {
    const validationMessage = this.#validateRequest(request);
    if (validationMessage) {
      return { kind: "bad_request", message: validationMessage };
    }

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/execute`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(this.#apiToken
            ? { Authorization: `Bearer ${this.#apiToken}` }
            : {}),
        },
        body: JSON.stringify(request),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return {
        kind: "unavailable",
        message: error instanceof Error ? error.message : "Sandbox unavailable.",
      };
    }

    if (!response.ok) {
      const message = await readErrorMessage(response);
      if (response.status === 400) {
        return { kind: "bad_request", message };
      }
      if (response.status === 401) {
        return { kind: "auth_failure", message };
      }
      return { kind: "unavailable", message };
    }

    try {
      const result = parseExecutionResult(await response.json());
      if (result.timedOut) {
        return { kind: "timeout", ...result };
      }
      if (result.exitCode === 0) {
        return { kind: "success", ...result };
      }
      return { kind: "code_failure", ...result };
    } catch (error) {
      return {
        kind: "unavailable",
        message:
          error instanceof Error
            ? `Invalid sandbox response: ${error.message}`
            : "Invalid sandbox response.",
      };
    }
  }

  #validateRequest(request: ExecuteCodeRequest): string | undefined {
    if (!EXECUTE_CODE_LANGUAGES.includes(request.language)) {
      return `Unsupported language: ${request.language}`;
    }
    if (!request.code) {
      return "Code is required.";
    }
    if (Buffer.byteLength(request.code, "utf8") > this.#maxCodeBytes) {
      return `Code exceeds the ${this.#maxCodeBytes}-byte limit.`;
    }
    if (
      request.timeoutMs !== undefined &&
      (!Number.isInteger(request.timeoutMs) ||
        request.timeoutMs < 1_000 ||
        request.timeoutMs > 20_000)
    ) {
      return "timeoutMs must be an integer between 1000 and 20000.";
    }
    return undefined;
  }
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { message?: unknown };
    if (typeof payload.message === "string") {
      return payload.message;
    }
  } catch {
    // Fall through to a status-based message.
  }
  return `Sandbox request failed with HTTP ${response.status}.`;
}

function parseExecutionResult(value: unknown): ExecutionDetails & {
  timedOut: boolean;
} {
  if (!isRecord(value)) {
    throw new TypeError("response must be an object");
  }

  const { stdout, stderr, exitCode, timedOut, durationMs, artifacts } = value;
  if (
    typeof stdout !== "string" ||
    typeof stderr !== "string" ||
    (typeof exitCode !== "number" && exitCode !== null) ||
    typeof timedOut !== "boolean" ||
    typeof durationMs !== "number"
  ) {
    throw new TypeError("response fields have invalid types");
  }

  return {
    stdout,
    stderr,
    exitCode,
    timedOut,
    durationMs,
    artifacts: parseArtifacts(artifacts),
  };
}

function parseArtifacts(value: unknown): Artifact[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new TypeError("artifacts must be an array");
  }
  return value.map((artifact, index) => {
    if (!isRecord(artifact) ||
        typeof artifact.name !== "string" || !artifact.name ||
        typeof artifact.url !== "string" || !artifact.url ||
        typeof artifact.contentType !== "string" || !artifact.contentType ||
        typeof artifact.sizeBytes !== "number" ||
        !Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0) {
      throw new TypeError(`artifact ${index} has invalid fields`);
    }
    return {
      name: artifact.name,
      url: artifact.url,
      contentType: artifact.contentType,
      sizeBytes: artifact.sizeBytes,
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}