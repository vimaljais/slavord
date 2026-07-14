export function extractVoiceActivation(text: string): string | undefined {
  const match = text.trim().match(/^(?:(?:hey\s+)?mac|मैक)[,.:]?\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

export function isStopSpeakingCommand(text: string): boolean {
  return /^(?:(?:(?:hey\s+)?mac|मैक)[,.:]?\s+)?(?:stop|stop speaking|be quiet|quiet|रुको|बोलना बंद करो|चुप)[.!।]?$/i
    .test(text.trim());
}

export function isPlausibleTranscript(
  text: string,
  durationMs: number,
  maxCharactersPerSecond = 40,
): boolean {
  if (durationMs <= 0) {
    return false;
  }
  return text.trim().length / (durationMs / 1_000) <= maxCharactersPerSecond;
}