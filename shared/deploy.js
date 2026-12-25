/**
 * Registers a bot's slash commands. By default guild commands (instant) when
 * DISCORD_GUILD_ID is set; global registration is opt-in with
 * KRYNEX_DEPLOY_GLOBAL=1 because Discord takes up to an hour to propagate it.
 */
import { REST, Routes } from 'discord.js';

export async function deployCommands({ token, clientId, guildId, commands, log, deployGlobal = false }) {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = commands.map(c => (typeof c.toJSON === 'function' ? c.toJSON() : c));

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    log?.info(`registered ${body.length} slash command(s) in guild ${guildId}`);
    if (deployGlobal) {
      await rest.put(Routes.applicationCommands(clientId), { body });
      log?.info(`also registered ${body.length} global slash command(s)`);
    }
    return;
  }
  await rest.put(Routes.applicationCommands(clientId), { body });
  log?.info(`registered ${body.length} global slash command(s)`);
}

export function tokenLooksValid(token) {
  return typeof token === 'string' && token.length > 30 && /^[A-Za-z0-9_.-]+$/.test(token);
}
