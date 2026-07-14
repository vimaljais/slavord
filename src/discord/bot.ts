import {
  Client,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
} from "discord.js";
import { ConversationAgent } from "../agent/conversation-agent.ts";
import {
  ConversationMemoryStore,
  conversationKey,
} from "../agent/conversation-memory.ts";
import { TurnController } from "../agent/turn-controller.ts";
import {
  loadLocalEnvironment,
  optionalNumberInRange,
  optionalPositiveInteger,
  requireEnvironment,
} from "../config.ts";
import { NvidiaNimClient } from "../llm/nvidia-nim-client.ts";
import { OrchestratorClient } from "../orchestrator/client.ts";
import { Logger } from "../logger.ts";
import { acquireProcessLock } from "../process-lock.ts";
import { TavilySearchClient } from "../search/tavily-client.ts";
import { TranscriptionClient, type TranscriptionResult } from "../transcription/client.ts";
import {
  selectSpeechLanguage,
  TextToSpeechClient,
  type SpeechSynthesizer,
} from "../tts/client.ts";
import { MagpieTtsClient } from "../tts/magpie-client.ts";
import {
  extractVoiceActivation,
  isEndFollowUpCommand,
  isPlausibleTranscript,
  isStopSpeakingCommand,
  isUtteranceLongEnough,
} from "../voice/activation.ts";
import { DiscordVoiceConnector, type CapturedUtterance } from "../voice/discord-voice-connector.ts";
import { VoiceAdmissionController } from "../voice/admission.ts";
import { VoiceFollowUpTracker } from "../voice/follow-up.ts";
import { VoiceSessionManager } from "../voice/session-manager.ts";
import { createExecutionAttachments, splitDiscordMessage } from "./response.ts";

loadLocalEnvironment();
const releaseProcessLock = acquireProcessLock("discord-bot");

const discordToken = requireEnvironment("DISCORD_TOKEN");
const nim = new NvidiaNimClient({
  apiKey: requireEnvironment("NVIDIA_API_KEY"),
  ...(process.env.NVIDIA_NIM_BASE_URL
    ? { baseUrl: process.env.NVIDIA_NIM_BASE_URL }
    : {}),
  ...(process.env.NVIDIA_NIM_MODEL ? { model: process.env.NVIDIA_NIM_MODEL } : {}),
});
const maxCodeBytes = optionalPositiveInteger("MAX_CODE_BYTES");
const orchestrator = new OrchestratorClient({
  ...(process.env.ORCHESTRATOR_BASE_URL
    ? { baseUrl: process.env.ORCHESTRATOR_BASE_URL }
    : {}),
  ...(process.env.ORCHESTRATOR_API_TOKEN
    ? { apiToken: process.env.ORCHESTRATOR_API_TOKEN }
    : {}),
  ...(maxCodeBytes === undefined ? {} : { maxCodeBytes }),
});
const webSearch = process.env.TAVILY_API_KEY
  ? new TavilySearchClient({ apiKey: process.env.TAVILY_API_KEY })
  : undefined;
const agent = new ConversationAgent(nim, orchestrator, webSearch);
const transcription = new TranscriptionClient({
  ...(process.env.AI_RUNTIME_BASE_URL
    ? { baseUrl: process.env.AI_RUNTIME_BASE_URL }
    : {}),
});
const tts: SpeechSynthesizer = createSpeechSynthesizer();
const log = new Logger("discord-bot");
const voiceMinConfidence = optionalNumberInRange("VOICE_MIN_CONFIDENCE", 0, 1) ?? 0.35;
const voiceMinUtteranceMs = optionalPositiveInteger("VOICE_MIN_UTTERANCE_MS") ?? 2_000;
const voiceFollowUpMs = optionalPositiveInteger("VOICE_FOLLOW_UP_MS") ?? 30_000;
const memoryMaxTurns = optionalPositiveInteger("MEMORY_MAX_TURNS");
const memoryMaxCharacters = optionalPositiveInteger("MEMORY_MAX_CHARACTERS");
const botUsername = "mac";
const activeChannels = new Set<string>();
const turns = new TurnController();
const voiceAdmission = new VoiceAdmissionController();
const memory = new ConversationMemoryStore({
  ...(memoryMaxTurns === undefined ? {} : { maxTurns: memoryMaxTurns }),
  ...(memoryMaxCharacters === undefined ? {} : { maxCharacters: memoryMaxCharacters }),
});
const voiceFollowUps = new VoiceFollowUpTracker(voiceFollowUpMs);
const voiceSessions = new VoiceSessionManager(
  new DiscordVoiceConnector(handleCapturedUtterance),
);
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

client.once(Events.ClientReady, async (readyClient) => {
  if (readyClient.user.username !== botUsername) {
    try {
      await readyClient.user.setUsername(botUsername);
      log.info("bot_username_changed", { botUser: readyClient.user.tag });
    } catch (error) {
      log.error("bot_username_change_failed", error, { requestedUsername: botUsername });
    }
  }
  log.info("bot_ready", { botUser: readyClient.user.tag });
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) {
    return;
  }

  log.info("command_received", {
    command: interaction.commandName,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    userId: interaction.user.id,
  });

  try {
    if (interaction.commandName === "ask") {
      await handleAsk(interaction);
    } else if (interaction.commandName === "join") {
      await handleJoin(interaction);
    } else if (interaction.commandName === "leave") {
      await handleLeave(interaction);
    } else if (interaction.commandName === "listen") {
      await handleListen(interaction);
    } else if (interaction.commandName === "stop") {
      await handleStop(interaction);
    } else if (interaction.commandName === "status") {
      await handleStatus(interaction);
    } else if (interaction.commandName === "forget") {
      const key = conversationKey(interaction.guildId, interaction.channelId);
      turns.cancel(key);
      const cleared = memory.clear(key);
      log.info("conversation_memory_cleared", {
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        hadMemory: cleared,
      });
      if (interaction.guildId) {
        voiceFollowUps.clearGuild(interaction.guildId);
      }
      await interaction.reply("I've forgotten this channel's conversation.");
    }
  } catch (error) {
    if (isAbortError(error)) {
      log.info("command_cancelled", { command: interaction.commandName });
      const message = "That request was cancelled.";
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(message).catch(() => undefined);
      } else {
        await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
      }
      return;
    }
    log.error("command_failed", error, { command: interaction.commandName });
    const message = "I couldn't complete that request. Check the bot logs for details.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message).catch(() => undefined);
    } else {
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    }
  }
});

async function handleAsk(interaction: ChatInputCommandInteraction): Promise<void> {
  const key = conversationKey(interaction.guildId, interaction.channelId);
  if (activeChannels.has(key)) {
    await interaction.reply({
      content: "This channel already has an agent request in progress.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();
  const prompt = interaction.options.getString("prompt", true);
  const turn = turns.start(key);
  try {
    const result = await runRememberedTurn(
      key,
      `${interaction.user.displayName}: ${prompt}`,
      undefined,
      turn.signal,
    );
    turn.signal.throwIfAborted();
    const chunks = splitDiscordMessage(result.text);
    await interaction.editReply({
      content: chunks[0]!,
      files: createExecutionAttachments(result),
      allowedMentions: { parse: [] },
    });
    for (const chunk of chunks.slice(1)) {
      await interaction.followUp({ content: chunk, allowedMentions: { parse: [] } });
    }
  } finally {
    turn.finish();
  }
}

async function handleCapturedUtterance(utterance: CapturedUtterance): Promise<void> {
  const session = voiceSessions.session;
  if (!session || session.guildId !== utterance.guildId || !session.listening) {
    log.info("utterance_discarded_inactive", {
      guildId: utterance.guildId,
      userId: utterance.userId,
    });
    return;
  }
  const key = conversationKey(session.guildId, session.textChannelId);
  const followUpActive = voiceFollowUps.isActive(utterance.guildId, utterance.userId);
  if (!isUtteranceLongEnough(utterance.durationMs, voiceMinUtteranceMs)) {
    if (voiceSessions.isSpeaking(utterance.guildId) || followUpActive) {
      await handleShortControlUtterance(utterance, key);
      return;
    }
    log.info("activation_rejected", {
      turnId: utterance.turnId,
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: "utterance_too_short",
      durationMs: utterance.durationMs,
      thresholdMs: voiceMinUtteranceMs,
    });
    return;
  }
  const user = await client.users.fetch(utterance.userId);
  if (user.bot) {
    log.info("utterance_discarded_bot", { userId: utterance.userId });
    return;
  }

  if (activeChannels.has(key)) {
    log.info("activation_rejected", {
      turnId: utterance.turnId,
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: "agent_busy",
    });
    return;
  }

  const admission = voiceAdmission.tryAcquire(utterance.guildId);
  if (!admission) {
    log.info("activation_rejected", {
      turnId: utterance.turnId,
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: "gpu_busy",
    });
    return;
  }

  const wakeWordRequired = !followUpActive;
  let transcript: TranscriptionResult;
  let reusedActivation = false;
  try {
    log.info("voice_activation_started", {
      turnId: utterance.turnId,
      guildId: utterance.guildId,
      userId: utterance.userId,
      wakeWordRequired,
    });
    const activation = await transcription.detectActivation({
      wav: utterance.wav,
      sessionId: utterance.guildId,
      userId: utterance.userId,
      turnId: utterance.turnId,
      requireWakeWord: wakeWordRequired,
    });
    log.info("voice_activation_completed", {
      turnId: utterance.turnId,
      guildId: utterance.guildId,
      userId: utterance.userId,
      speechDetected: activation.speechDetected,
      wakeWordDetected: activation.wakeWordDetected,
      confidence: activation.confidence,
      followUpActive,
    });
    if (!activation.speechDetected || (wakeWordRequired && !activation.wakeWordDetected)) {
      log.info("activation_rejected", {
        turnId: utterance.turnId,
        guildId: utterance.guildId,
        userId: utterance.userId,
        reason: activation.speechDetected ? "wake_word_not_detected" : "no_speech_detected",
      });
      return;
    }
    transcript = activation.text && activation.language
      ? {
          text: activation.text,
          language: activation.language,
          confidence: activation.confidence,
          durationMs: activation.durationMs,
        }
      : await transcribeUtterance(utterance);
    reusedActivation = Boolean(activation.text);
  } finally {
    admission.release();
  }
  log.info("transcription_completed", {
    turnId: utterance.turnId,
    guildId: utterance.guildId,
    userId: utterance.userId,
    language: transcript.language,
    confidence: transcript.confidence,
    textLength: transcript.text.length,
    reusedActivation,
    ...(process.env.LOG_TRANSCRIPTS === "true" ? { transcript: transcript.text } : {}),
  });
  if (!isPlausibleTranscript(transcript.text, utterance.durationMs)) {
    log.info("activation_rejected", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: "implausible_transcript_rate",
      durationMs: utterance.durationMs,
      textLength: transcript.text.length,
    });
    return;
  }

  if (followUpActive &&
      transcript.confidence >= voiceMinConfidence &&
      isEndFollowUpCommand(transcript.text)) {
    turns.cancel(key);
    voiceFollowUps.clear(utterance.guildId, utterance.userId);
    voiceSessions.stopSpeaking(utterance.guildId);
    log.info("voice_follow_up_ended", { guildId: utterance.guildId, userId: utterance.userId });
    return;
  }

  if (transcript.confidence >= voiceMinConfidence &&
      voiceSessions.isSpeaking(utterance.guildId) &&
      isStopSpeakingCommand(transcript.text)) {
    turns.cancel(key);
    voiceSessions.stopSpeaking(utterance.guildId);
    log.info("voice_stop_command", { guildId: utterance.guildId, userId: utterance.userId });
    return;
  }

  const activatedPrompt = extractVoiceActivation(transcript.text);
  const prompt = followUpActive ? activatedPrompt ?? transcript.text.trim() : activatedPrompt;
  if (!prompt || transcript.confidence < voiceMinConfidence) {
    log.info("activation_rejected", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: prompt ? "low_confidence" : "missing_bot_name",
      ...(prompt ? { confidence: transcript.confidence, threshold: voiceMinConfidence } : {}),
    });
    return;
  }

  const turn = turns.start(key);
  try {
    if (voiceSessions.stopSpeaking(utterance.guildId)) {
      log.info("playback_interrupted_by_request", {
        guildId: utterance.guildId,
        userId: utterance.userId,
      });
    }

    log.info("voice_agent_turn_started", { guildId: utterance.guildId, userId: utterance.userId });
    const agentStarted = performance.now();
    const result = await runRememberedTurn(
      key,
      `${user.displayName}: ${prompt}`,
      transcript.language,
      turn.signal,
    );
    turn.signal.throwIfAborted();
    log.info("voice_agent_response_ready", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      latencyMs: Math.round(performance.now() - agentStarted),
      textLength: result.text.length,
    });
    log.info("speech_synthesis_started", { guildId: utterance.guildId, textLength: result.text.length });
    const speechLanguage = selectSpeechLanguage(result.text, transcript.language);
    const pcm = await tts.synthesizeDiscordPcm(result.text, speechLanguage, turn.signal);
    turn.signal.throwIfAborted();
    log.info("speech_stream_ready", {
      guildId: utterance.guildId,
      language: speechLanguage,
      provider: tts.provider,
    });
    if (await voiceSessions.speak(utterance.guildId, pcm) === "not_connected") {
      log.info("voice_response_discarded", { guildId: utterance.guildId, reason: "disconnected" });
      return;
    }
    if (!turn.isCurrent()) {
      return;
    }
    voiceFollowUps.activate(utterance.guildId, utterance.userId);
    log.info("voice_agent_turn_completed", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      executions: result.executions.length,
    });
  } finally {
    turn.finish();
  }
}

async function handleShortControlUtterance(
  utterance: CapturedUtterance,
  key: string,
): Promise<void> {
  const activation = await transcription.detectActivation({
    wav: utterance.wav,
    sessionId: utterance.guildId,
    userId: utterance.userId,
    turnId: utterance.turnId,
    requireWakeWord: false,
  });
  if (!activation.speechDetected) {
    log.info("activation_rejected", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      reason: "short_control_no_speech",
    });
    return;
  }
  const transcript = activation.text && activation.language
    ? {
        text: activation.text,
        language: activation.language,
        confidence: activation.confidence,
        durationMs: activation.durationMs,
      }
    : await transcribeUtterance(utterance);
  const confident = transcript.confidence >= voiceMinConfidence &&
    isPlausibleTranscript(transcript.text, utterance.durationMs);
  if (confident && isEndFollowUpCommand(transcript.text)) {
    turns.cancel(key);
    voiceFollowUps.clear(utterance.guildId, utterance.userId);
    voiceSessions.stopSpeaking(utterance.guildId);
    log.info("voice_follow_up_ended", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      shortControl: true,
    });
    return;
  }
  if (confident && voiceSessions.isSpeaking(utterance.guildId) &&
      isStopSpeakingCommand(transcript.text)) {
    turns.cancel(key);
    voiceSessions.stopSpeaking(utterance.guildId);
    log.info("voice_stop_command", {
      guildId: utterance.guildId,
      userId: utterance.userId,
      shortControl: true,
    });
    return;
  }
  log.info("activation_rejected", {
    turnId: utterance.turnId,
    guildId: utterance.guildId,
    userId: utterance.userId,
    reason: "short_control_not_detected",
    durationMs: utterance.durationMs,
  });
}

async function transcribeUtterance(utterance: CapturedUtterance) {
  log.info("transcription_started", {
    guildId: utterance.guildId,
    userId: utterance.userId,
    durationMs: utterance.durationMs,
  });
  return transcription.transcribe({
    wav: utterance.wav,
    sessionId: utterance.guildId,
    userId: utterance.userId,
    turnId: utterance.turnId,
  });
}

function createSpeechSynthesizer(): SpeechSynthesizer {
  const provider = process.env.TTS_PROVIDER?.toLowerCase() ?? "kokoro";
  if (provider === "magpie") {
    const baseUrl = process.env.MAGPIE_TTS_BASE_URL;
    if (!baseUrl) {
      throw new Error("Set MAGPIE_TTS_BASE_URL when TTS_PROVIDER=magpie.");
    }
    return new MagpieTtsClient({
      baseUrl,
      ...(process.env.MAGPIE_TTS_API_KEY ? { apiKey: process.env.MAGPIE_TTS_API_KEY } : {}),
      ...(process.env.MAGPIE_ENGLISH_VOICE
        ? { englishVoice: process.env.MAGPIE_ENGLISH_VOICE }
        : {}),
      ...(process.env.MAGPIE_HINDI_VOICE
        ? { hindiVoice: process.env.MAGPIE_HINDI_VOICE }
        : {}),
    });
  }
  if (provider !== "kokoro") {
    throw new Error(`Unsupported TTS_PROVIDER: ${provider}`);
  }
  return new TextToSpeechClient({
    ...(process.env.TTS_BASE_URL
      ? { baseUrl: process.env.TTS_BASE_URL }
      : process.env.AI_RUNTIME_BASE_URL
        ? { baseUrl: process.env.AI_RUNTIME_BASE_URL }
        : {}),
  });
}

async function handleJoin(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.inCachedGuild() || !(interaction.member instanceof GuildMember)) {
    await interaction.reply({ content: "Use /join from the server where you want a voice session.", flags: MessageFlags.Ephemeral });
    return;
  }
  const channel = interaction.member.voice.channel;
  if (!channel) {
    await interaction.reply({ content: "Join a voice channel first, then run /join.", flags: MessageFlags.Ephemeral });
    return;
  }
  const botMember = interaction.guild.members.me!;
  const botPermissions = channel.permissionsFor(botMember);
  if (!botPermissions.has([
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.Connect,
    PermissionFlagsBits.Speak,
  ])) {
    await interaction.reply({ content: "I need View Channel, Connect, and Speak permissions in that voice channel.", flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply();
  const result = await voiceSessions.join({
    guildId: interaction.guildId,
    voiceChannelId: channel.id,
    textChannelId: interaction.channelId,
    startedBy: interaction.user.id,
    channel,
  });
  if (result.kind === "busy") {
    await interaction.editReply("Another voice session is already active. End it with /leave first.");
  } else if (result.kind === "already_joined") {
    await interaction.editReply("I'm already connected there. Listening is still controlled by /listen and /stop.");
  } else {
    voiceFollowUps.clearGuild(interaction.guildId);
    log.info("voice_session_joined", { guildId: interaction.guildId, voiceChannelId: channel.id });
    await interaction.editReply("Joined and listening. Say “Mac” before a request. Audio is discarded after transcription. Use /stop to pause or /leave to disconnect.");
  }
}

async function handleLeave(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: "There is no server voice session here.", flags: MessageFlags.Ephemeral });
    return;
  }
  const session = voiceSessions.session;
  if (session?.guildId === interaction.guildId) {
    turns.cancel(conversationKey(session.guildId, session.textChannelId));
  }
  const left = voiceSessions.leave(interaction.guildId);
  if (left && session) {
    memory.clear(conversationKey(session.guildId, session.textChannelId));
    voiceFollowUps.clearGuild(session.guildId);
  }
  log.info("voice_session_leave", { guildId: interaction.guildId, left });
  await interaction.reply(left
    ? "Voice session ended. In-memory voice state has been discarded."
    : "There is no active voice session in this server.");
}

async function runRememberedTurn(
  key: string,
  prompt: string,
  inputLanguage?: string,
  signal?: AbortSignal,
) {
  activeChannels.add(key);
  const memoryRevision = memory.revision(key);
  try {
    const result = await agent.run(prompt, inputLanguage, memory.history(key), signal);
    signal?.throwIfAborted();
    const remembered = memory.append(key, prompt, result.text, memoryRevision);
    log.info("conversation_memory_updated", {
      conversation: key,
      turns: memory.turnCount(key),
      remembered,
    });
    return result;
  } finally {
    activeChannels.delete(key);
  }
}

async function handleListen(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: "There is no server voice session here.", flags: MessageFlags.Ephemeral });
    return;
  }
  const result = voiceSessions.listen(interaction.guildId);
  log.info("voice_listen", { guildId: interaction.guildId, result });
  await interaction.reply(
    result === "listening"
      ? "Listening resumed. Say “Mac” before a request. /stop or /leave disables listening immediately."
      : result === "already_listening"
        ? "Listening is already enabled."
        : "Join a voice channel session with /join first.",
  );
}

async function handleStop(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: "There is no server voice session here.", flags: MessageFlags.Ephemeral });
    return;
  }
  const session = voiceSessions.session;
  if (session?.guildId === interaction.guildId) {
    turns.cancel(conversationKey(session.guildId, session.textChannelId));
  }
  voiceSessions.stopSpeaking(interaction.guildId);
  const result = voiceSessions.stop(interaction.guildId);
  if (result === "stopped") {
    voiceFollowUps.clearGuild(interaction.guildId);
  }
  log.info("voice_stop", { guildId: interaction.guildId, result });
  await interaction.reply(
    result === "stopped"
      ? "Listening is paused. No subsequent voice audio will be processed."
      : result === "already_stopped"
        ? "Listening is already paused."
        : "There is no active voice session in this server.",
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function handleStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const [health, speechHealth] = await Promise.all([
    orchestrator.health(),
    transcription.health(),
  ]);
  const voice = voiceSessions.session;
  const voiceStatus = voice
    ? `connected to <#${voice.voiceChannelId}>; listening ${voice.listening ? "on" : "off"}`
    : "not connected";
  const sandboxStatus = health.ok
    ? `healthy (${health.timestamp})`
    : `unavailable (${health.message})`;
  const speechStatus = speechHealth.ok
    ? `ready (${speechHealth.model} on ${speechHealth.gpu})`
    : `unavailable (${speechHealth.message})`;
  const rememberedTurns = memory.turnCount(
    conversationKey(interaction.guildId, interaction.channelId),
  );
  await interaction.editReply(
    `Bot: ready\nNVIDIA NIM: configured\nWeb search: ${webSearch ? "ready (Tavily)" : "unavailable (set TAVILY_API_KEY)"}\nSandbox: ${sandboxStatus}\nSpeech-to-text: ${speechStatus}\nText-to-speech: ${tts.provider}\nVoice: ${voiceStatus}\nMemory: ${rememberedTurns} turns in this channel`,
  );
}

const shutdown = async (signal: string) => {
  log.info("shutdown", { signal });
  voiceSessions.shutdown();
  client.destroy();
  releaseProcessLock();
};
process.once("exit", releaseProcessLock);
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await client.login(discordToken);