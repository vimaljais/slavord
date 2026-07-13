import { AttachmentBuilder } from "discord.js";
import type { AgentTurnResult } from "../agent/conversation-agent.ts";

const MESSAGE_LIMIT = 2_000;
const CHUNK_SIZE = 1_900;

export function splitDiscordMessage(text: string): string[] {
  if (!text) {
    return ["The agent returned an empty response."];
  }

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > MESSAGE_LIMIT) {
    const candidate = remaining.slice(0, CHUNK_SIZE);
    const breakAt = Math.max(candidate.lastIndexOf("\n"), candidate.lastIndexOf(" "));
    const end = breakAt > CHUNK_SIZE / 2 ? breakAt : CHUNK_SIZE;
    chunks.push(remaining.slice(0, end).trimEnd());
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

export function createExecutionAttachments(result: AgentTurnResult): AttachmentBuilder[] {
  return result.executions.flatMap((execution, index) => {
    const prefix = `execution-${index + 1}-${execution.language}`;
    return [
      new AttachmentBuilder(Buffer.from(execution.code, "utf8"), {
        name: `${prefix}-code.txt`,
      }),
      new AttachmentBuilder(Buffer.from(JSON.stringify(execution.outcome, null, 2), "utf8"), {
        name: `${prefix}-result.json`,
      }),
    ];
  });
}