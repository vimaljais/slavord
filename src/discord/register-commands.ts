import { REST, Routes } from "discord.js";
import { loadLocalEnvironment, requireEnvironment } from "../config.ts";
import { commands } from "./commands.ts";

loadLocalEnvironment();

const token = requireEnvironment("DISCORD_TOKEN");
const clientId = requireEnvironment("DISCORD_CLIENT_ID");
const guildId = requireEnvironment("DISCORD_GUILD_ID");

const rest = new REST({ version: "10" }).setToken(token);
await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
  body: commands,
});

console.log(`Registered ${commands.length} guild commands.`);