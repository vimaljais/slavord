export function extractVoiceActivation(text: string): string | undefined {
  const match = text.trim().match(/^(?:(?:hey\s+)?(?:ma(?:c|ck|k|x)|me(?:c|ck|k|x))|मैक)[,.:]?\s+(.+)$/i);
  return match?.[1]?.trim() || undefined;
}

export function isStopSpeakingCommand(text: string): boolean {
  return /^(?:(?:(?:hey\s+)?(?:ma(?:c|ck|k|x)|me(?:c|ck|k|x))|मैक)[,.:]?\s+)?(?:stop|stop speaking|be quiet|quiet|रुको|बोलना बंद करो|चुप)[.!।]?$/i
    .test(text.trim());
}

export function isEndFollowUpCommand(text: string): boolean {
  return /^(?:(?:(?:hey\s+)?(?:ma(?:c|ck|k|x)|me(?:c|ck|k|x))|मैक)[,.:]?\s+(?:stop(?:\s+listening)?|go to sleep|sleep)|(?:stop(?:\s+listening)?|go to sleep|sleep)[,.:]?\s+(?:(?:hey\s+)?(?:ma(?:c|ck|k|x)|me(?:c|ck|k|x))|मैक))[.!।]?$/i
    .test(text.trim());
}

export function isUtteranceLongEnough(durationMs: number, minimumMs: number): boolean {
  return durationMs > minimumMs;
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