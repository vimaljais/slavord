import { SlashCommandBuilder } from "discord.js";

export const commands = [
  new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Ask the agent a question or request a sandboxed calculation.")
    .addStringOption((option) =>
      option
        .setName("prompt")
        .setDescription("What you want the agent to answer or calculate.")
        .setMaxLength(2_000)
        .setRequired(true),
    ),
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join your current voice channel and start the listening session."),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("End the active voice session and discard its in-memory state."),
  new SlashCommandBuilder()
    .setName("listen")
    .setDescription("Explicitly enable listening for the active voice session."),
  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Immediately pause listening without leaving voice."),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Check the bot and sandbox status."),
  new SlashCommandBuilder()
    .setName("reset")
    .setDescription("Clear this channel's in-memory conversation state."),
].map((command) => command.toJSON());