import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  StreamType,
  type AudioReceiveStream,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import type { VoiceBasedChannel } from "discord.js";
import prism from "prism-media";
import { Logger } from "../logger.ts";
import { pcm48StereoToWav16Mono } from "./audio.ts";
import type { VoiceConnectionHandle, VoiceConnector } from "./session-manager.ts";

const CONNECTION_TIMEOUT_MS = 15_000;
const SILENCE_DURATION_MS = 600;
const MAX_UTTERANCE_MS = 30_000;
const MIN_UTTERANCE_MS = 250;

export type CapturedUtterance = {
  turnId: string;
  guildId: string;
  userId: string;
  wav: Buffer;
  durationMs: number;
};

export class DiscordVoiceConnector implements VoiceConnector<VoiceBasedChannel> {
  readonly #log = new Logger("voice-receiver");

  constructor(
    private readonly onUtterance: (utterance: CapturedUtterance) => Promise<void>,
  ) {}

  async connect(channel: VoiceBasedChannel): Promise<VoiceConnectionHandle> {
    this.#log.info("connection_start", { guildId: channel.guild.id, voiceChannelId: channel.id });
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    connection.on("error", (error) => {
      this.#log.error("connection_error", error, {
        guildId: channel.guild.id,
        voiceChannelId: channel.id,
        status: connection.state.status,
      });
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, CONNECTION_TIMEOUT_MS);
    } catch (error) {
      connection.destroy();
      this.#log.error("connection_failed", error, { guildId: channel.guild.id });
      throw error;
    }

    this.#log.info("connection_ready", { guildId: channel.guild.id, voiceChannelId: channel.id });
    const player = createAudioPlayer();
    const playerSubscription = connection.subscribe(player);
    if (!playerSubscription) {
      connection.destroy();
      throw new Error("Discord voice connection could not subscribe to audio playback.");
    }
    player.on("error", (error) => {
      this.#log.error("playback_failed", error, { guildId: channel.guild.id });
    });
    let listening = false;
    const activeStreams = new Map<string, AudioReceiveStream>();
    const onSpeakingStart = (userId: string) => {
      if (!listening || activeStreams.has(userId)) {
        return;
      }
      this.#captureUser(connection.receiver, channel.guild.id, userId, activeStreams);
    };
    connection.receiver.speaking.on("start", onSpeakingStart);

    return {
      destroy: () => {
        listening = false;
        connection.receiver.speaking.off("start", onSpeakingStart);
        destroyStreams(activeStreams);
        player.stop(true);
        playerSubscription.unsubscribe();
        connection.destroy();
        this.#log.info("connection_destroyed", { guildId: channel.guild.id });
      },
      onDestroyed: (listener) => {
        connection.on(VoiceConnectionStatus.Destroyed, listener);
      },
      isSpeaking: () => player.state.status !== AudioPlayerStatus.Idle,
      speak: async (pcm) => {
        const durationMs = Buffer.isBuffer(pcm)
          ? Math.round(pcm.length / (48_000 * 2 * 2) * 1_000)
          : undefined;
        const source = Buffer.isBuffer(pcm) ? [pcm] : pcm;
        const resource = createAudioResource(Readable.from(source), { inputType: StreamType.Raw });
        this.#log.info("playback_started", {
          guildId: channel.guild.id,
          streaming: !Buffer.isBuffer(pcm),
          ...(durationMs === undefined ? {} : { durationMs }),
        });
        player.play(resource);
        await entersState(
          player,
          AudioPlayerStatus.Idle,
          durationMs === undefined ? 120_000 : Math.max(10_000, durationMs + 10_000),
        );
        this.#log.info("playback_completed", {
          guildId: channel.guild.id,
          ...(durationMs === undefined ? {} : { durationMs }),
        });
      },
      stopSpeaking: () => {
        if (player.stop(true)) {
          this.#log.info("playback_interrupted", { guildId: channel.guild.id });
        }
      },
      setListening: (enabled) => {
        listening = enabled;
        if (!enabled) {
          destroyStreams(activeStreams);
        }
        this.#log.info("listening_changed", {
          guildId: channel.guild.id,
          listening: enabled,
        });
      },
    };
  }

  #captureUser(
    receiver: ReturnType<typeof joinVoiceChannel>["receiver"],
    guildId: string,
    userId: string,
    activeStreams: Map<string, AudioReceiveStream>,
  ): void {
    this.#log.info("speaker_started", { guildId, userId });
    const opus = receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: SILENCE_DURATION_MS },
    });
    activeStreams.set(userId, opus);
    const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
    const chunks: Buffer[] = [];
    let completed = false;
    const maximumTimer = setTimeout(() => opus.destroy(), MAX_UTTERANCE_MS);

    opus.pipe(decoder);
    opus.once("close", () => decoder.end());
    decoder.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    decoder.on("error", (error) => {
      this.#log.error("decode_failed", error, { guildId, userId });
      opus.destroy();
    });
    const complete = () => {
      if (completed) return;
      completed = true;
      clearTimeout(maximumTimer);
      activeStreams.delete(userId);
      const { wav, durationMs } = pcm48StereoToWav16Mono(Buffer.concat(chunks));
      const turnId = randomUUID();
      if (durationMs < MIN_UTTERANCE_MS) {
        this.#log.info("utterance_rejected_short", { guildId, userId, durationMs });
        return;
      }
      this.#log.info("utterance_captured", {
        turnId,
        guildId,
        userId,
        durationMs,
        wavBytes: wav.length,
      });
      void this.onUtterance({ turnId, guildId, userId, wav, durationMs }).catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          this.#log.info("utterance_pipeline_cancelled", { turnId, guildId, userId });
          return;
        }
        this.#log.error("utterance_pipeline_failed", error, { turnId, guildId, userId });
      });
    };
    decoder.once("end", complete);
    decoder.once("close", complete);
  }
}

function destroyStreams(streams: Map<string, AudioReceiveStream>): void {
  for (const stream of streams.values()) {
    stream.destroy();
  }
  streams.clear();
}