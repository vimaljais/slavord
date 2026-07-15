export type ArtifactFollowUp = "status" | "resend" | "revise" | undefined;

export function classifyArtifactFollowUp(prompt: string): ArtifactFollowUp {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  if (/\b(?:send|share|attach|post|upload|dm|message)\b[^.!?]{0,80}\b(?:it|again|file|presentation|slides?|powerpoint|pptx?|pdf|document|spreadsheet)\b/i.test(normalized) ||
      /\b(?:send|share|attach|post|upload)\s+(?:it\s+)?again\b/i.test(normalized)) {
    return "resend";
  }
  if (/\b(?:add|change|update|edit|modify|remove|include|expand|revise|redo|regenerate|convert)\b[^.!?]{0,120}(?:\b(?:it|file|presentation|slides?|powerpoint|pptx?|pdf|document|spreadsheet)\b|$)/i.test(normalized) ||
      /\bmake\s+it\b/i.test(normalized)) {
    return "revise";
  }
  if (/\b(?:where|status|ready|done|finished|complete|completed|created|prepared|working)\b[^.!?]{0,80}\b(?:it|file|presentation|slides?|powerpoint|pptx?|pdf|document|spreadsheet)\b/i.test(normalized) ||
      /\b(?:is it ready|did you (?:finish|create|make) it|what happened to (?:it|the file)|where is it)\b/i.test(normalized)) {
    return "status";
  }
  return undefined;
}