import {
  Client,
  Events,
  GatewayIntentBits,
  type ChatInputCommandInteraction,
} from "discord.js";
import { ConversationAgent } from "../agent/conversation-agent.ts";
import {
  loadLocalEnvironment,
  optionalPositiveInteger,
  requireEnvironment,
} from "../config.ts";
import { NvidiaNimClient } from "../llm/nvidia-nim-client.ts";
import { OrchestratorClient } from "../orchestrator/client.ts";
import { createExecutionAttachments, splitDiscordMessage } from "./response.ts";

loadLocalEnvironment();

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
const agent = new ConversationAgent(nim, orchestrator);
const activeChannels = new Set<string>();
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Discord bot ready as ${readyClient.user.tag}.`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) {
    return;
  }

  try {
    if (interaction.commandName === "ask") {
      await handleAsk(interaction);
    } else if (interaction.commandName === "status") {
      await handleStatus(interaction);
    } else if (interaction.commandName === "reset") {
      activeChannels.delete(interaction.channelId);
      await interaction.reply("This channel's in-memory conversation state is clear.");
    }
  } catch (error) {
    console.error("Discord interaction failed", error);
    const message = "I couldn't complete that request. Check the bot logs for details.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message).catch(() => undefined);
    } else {
      await interaction.reply({ content: message, ephemeral: true }).catch(() => undefined);
    }
  }
});

async function handleAsk(interaction: ChatInputCommandInteraction): Promise<void> {
  if (activeChannels.has(interaction.channelId)) {
    await interaction.reply({
      content: "This channel already has an agent request in progress.",
      ephemeral: true,
    });
    return;
  }

  activeChannels.add(interaction.channelId);
  await interaction.deferReply();
  try {
    const prompt = interaction.options.getString("prompt", true);
    const result = await agent.run(prompt);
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
    activeChannels.delete(interaction.channelId);
  }
}

async function handleStatus(interaction: ChatInputCommandInteraction): Promise<void> {
  await interaction.deferReply({ ephemeral: true });
  const health = await orchestrator.health();
  await interaction.editReply(
    health.ok
      ? `Bot: ready\nNVIDIA NIM: configured\nSandbox: healthy (${health.timestamp})`
      : `Bot: ready\nNVIDIA NIM: configured\nSandbox: unavailable (${health.message})`,
  );
}

const shutdown = async (signal: string) => {
  console.log(`Received ${signal}; disconnecting Discord bot.`);
  client.destroy();
};
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await client.login(discordToken);