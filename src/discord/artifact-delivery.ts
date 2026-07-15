import { AttachmentBuilder } from "discord.js";
import type { Artifact } from "../orchestrator/client.ts";

const OBJECT_PATH = /^\/objects\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[a-zA-Z0-9._-]+$/i;
const ALLOWED_EXTENSIONS = new Set([
  ".pptx", ".pdf", ".docx", ".xlsx", ".csv", ".json", ".txt", ".md",
  ".png", ".jpg", ".jpeg", ".webp", ".svg", ".zip",
  ".py", ".js", ".ts", ".sh", ".html", ".css",
]);

export type ArtifactDelivery = {
  attachments: AttachmentBuilder[];
  links: string[];
};

export type ArtifactDeliveryOptions = {
  trustedBaseUrl: string;
  downloadBaseUrl?: string;
  maxFiles?: number;
  maxTotalBytes?: number;
  fetch?: typeof globalThis.fetch;
};

export class ArtifactDeliveryService {
  readonly #trustedBaseUrl: URL;
  readonly #downloadBaseUrl: URL;
  readonly #maxFiles: number;
  readonly #maxTotalBytes: number;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: ArtifactDeliveryOptions) {
    this.#trustedBaseUrl = normalizedBaseUrl(options.trustedBaseUrl);
    this.#downloadBaseUrl = normalizedBaseUrl(options.downloadBaseUrl ?? options.trustedBaseUrl);
    this.#maxFiles = options.maxFiles ?? 8;
    this.#maxTotalBytes = options.maxTotalBytes ?? 23 * 1_024 * 1_024;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async prepare(artifacts: Artifact[], signal?: AbortSignal): Promise<ArtifactDelivery> {
    const attachments: AttachmentBuilder[] = [];
    const links: string[] = [];
    let totalBytes = 0;

    for (const [index, artifact] of artifacts.entries()) {
      signal?.throwIfAborted();
      const publicUrl = this.#validatePublicUrl(artifact.url);
      validateExtension(artifact.name);
      if (index >= this.#maxFiles || artifact.sizeBytes + totalBytes > this.#maxTotalBytes) {
        links.push(publicUrl.toString());
        continue;
      }
      const downloadUrl = new URL(publicUrl.pathname, this.#downloadBaseUrl);
      const response = await this.#fetch(downloadUrl, {
        redirect: "error",
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        throw new Error(`Artifact download failed with HTTP ${response.status}.`);
      }
      const contentLength = response.headers.get("content-length");
      if (contentLength !== null) {
        const declaredLength = Number(contentLength);
        if (!Number.isSafeInteger(declaredLength) || declaredLength !== artifact.sizeBytes) {
          throw new Error(`Artifact size changed for ${artifact.name}.`);
        }
      }
      const data = await readBounded(response, artifact.sizeBytes, signal);
      if (data.byteLength !== artifact.sizeBytes) {
        throw new Error(`Artifact size changed for ${artifact.name}.`);
      }
      attachments.push(new AttachmentBuilder(data, {
        name: safeFilename(artifact.name),
        description: `Generated ${artifact.contentType} file`,
      }));
      totalBytes += data.byteLength;
    }

    return { attachments, links };
  }

  #validatePublicUrl(rawUrl: string): URL {
    const url = new URL(rawUrl);
    if (url.origin !== this.#trustedBaseUrl.origin || !OBJECT_PATH.test(url.pathname) ||
        url.search || url.hash) {
      throw new Error("Sandbox returned an untrusted artifact URL.");
    }
    return url;
  }
}

function normalizedBaseUrl(value: string): URL {
  const url = new URL(value.endsWith("/") ? value : `${value}/`);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Artifact base URL must use HTTP or HTTPS.");
  }
  return url;
}

function safeFilename(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return safe && safe !== "." && safe !== ".." ? safe : "artifact.bin";
}

function validateExtension(name: string): void {
  const dot = name.lastIndexOf(".");
  const extension = dot >= 0 ? name.slice(dot).toLowerCase() : "";
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error(`Unsupported artifact file type: ${extension || "none"}.`);
  }
}

async function readBounded(response: Response, expectedBytes: number, signal?: AbortSignal): Promise<Buffer> {
  if (!response.body) {
    throw new Error("Artifact download returned no body.");
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      received += value.byteLength;
      if (received > expectedBytes) {
        throw new Error("Artifact exceeded its declared size.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, received);
}