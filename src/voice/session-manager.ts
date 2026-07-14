export type VoiceSession = {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
  startedBy: string;
  listening: boolean;
};

export type VoiceConnectionHandle = {
  destroy(): void;
  isSpeaking(): boolean;
  onDestroyed(listener: () => void): void;
  speak(pcm: Buffer | AsyncIterable<Buffer>): Promise<void>;
  stopSpeaking(): void;
  setListening(listening: boolean): void;
};

export type VoiceConnector<Channel> = {
  connect(channel: Channel): Promise<VoiceConnectionHandle>;
};

export type JoinVoiceRequest<Channel> = {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
  startedBy: string;
  channel: Channel;
};

export type JoinVoiceResult =
  | { kind: "joined"; session: VoiceSession }
  | { kind: "already_joined"; session: VoiceSession }
  | { kind: "busy"; session: VoiceSession };

export class VoiceSessionManager<Channel> {
  #active: { session: VoiceSession; connection: VoiceConnectionHandle } | undefined;
  #joining = false;

  constructor(private readonly connector: VoiceConnector<Channel>) {}

  get session(): VoiceSession | undefined {
    return this.#active ? { ...this.#active.session } : undefined;
  }

  async join(request: JoinVoiceRequest<Channel>): Promise<JoinVoiceResult> {
    if (this.#active) {
      return this.#active.session.guildId === request.guildId &&
        this.#active.session.voiceChannelId === request.voiceChannelId
        ? { kind: "already_joined", session: { ...this.#active.session } }
        : { kind: "busy", session: { ...this.#active.session } };
    }
    if (this.#joining) {
      throw new Error("A voice connection is already being established.");
    }

    this.#joining = true;
    try {
      const connection = await this.connector.connect(request.channel);
      const session: VoiceSession = {
        guildId: request.guildId,
        voiceChannelId: request.voiceChannelId,
        textChannelId: request.textChannelId,
        startedBy: request.startedBy,
        listening: true,
      };
      this.#active = { session, connection };
      connection.setListening(true);
      connection.onDestroyed(() => {
        if (this.#active?.connection === connection) {
          this.#active = undefined;
        }
      });
      return { kind: "joined", session: { ...session } };
    } finally {
      this.#joining = false;
    }
  }

  listen(guildId: string): "listening" | "already_listening" | "not_connected" {
    if (!this.#active || this.#active.session.guildId !== guildId) {
      return "not_connected";
    }
    if (this.#active.session.listening) {
      return "already_listening";
    }
    this.#active.session.listening = true;
    this.#active.connection.setListening(true);
    return "listening";
  }

  stop(guildId: string): "stopped" | "already_stopped" | "not_connected" {
    if (!this.#active || this.#active.session.guildId !== guildId) {
      return "not_connected";
    }
    if (!this.#active.session.listening) {
      return "already_stopped";
    }
    this.#active.session.listening = false;
    this.#active.connection.setListening(false);
    return "stopped";
  }

  async speak(
    guildId: string,
    pcm: Buffer | AsyncIterable<Buffer>,
  ): Promise<"spoken" | "not_connected"> {
    if (!this.#active || this.#active.session.guildId !== guildId) {
      return "not_connected";
    }
    await this.#active.connection.speak(pcm);
    return "spoken";
  }

  isSpeaking(guildId: string): boolean {
    return this.#active?.session.guildId === guildId && this.#active.connection.isSpeaking();
  }

  stopSpeaking(guildId: string): boolean {
    if (!this.#active || this.#active.session.guildId !== guildId ||
        !this.#active.connection.isSpeaking()) {
      return false;
    }
    this.#active.connection.stopSpeaking();
    return true;
  }

  leave(guildId: string): boolean {
    if (!this.#active || this.#active.session.guildId !== guildId) {
      return false;
    }
    const { connection } = this.#active;
    this.#active = undefined;
    connection.stopSpeaking();
    connection.destroy();
    return true;
  }

  shutdown(): void {
    const connection = this.#active?.connection;
    this.#active = undefined;
    connection?.stopSpeaking();
    connection?.destroy();
  }
}