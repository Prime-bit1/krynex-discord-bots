/**
 * Optional CLI: apply the full KRYNEX `/setup` plan without typing in Discord.
 * Uses the Setup bot token from `.env`; safe to run repeatedly. Prefer
 * `/setup` in Discord — both call the exact same `runSetup()` code path.
 *
 * Usage: npm run apply-setup
 */
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { env, loadEnv, makeLogger } from '../shared/env.js';
import { tokenLooksValid } from '../shared/deploy.js';
import { runSetup } from '../setup-bot/run.js';

loadEnv();
const log = makeLogger('apply-setup');
const token = env('DISCORD_SETUP_BOT_TOKEN');
const guildId = env('DISCORD_GUILD_ID', '');
const botClientIds = {
  updateFeed: env('UPDATE_BOT_CLIENT_ID') || env('DISCORD_UPDATE_CLIENT_ID'),
  robloxWatch: env('ROBLOX_BOT_CLIENT_ID') || env('DISCORD_ROBLOX_CLIENT_ID')
};

if (!tokenLooksValid(token)) {
  console.error('DISCORD_SETUP_BOT_TOKEN is missing or invalid in discord-bots/.env');
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const done = new Promise((resolve, reject) => {
  client.once(Events.ClientReady, resolve);
  client.once(Events.Error, reject);
});

try {
  await client.login(token);
  await done;
  const guild = guildId
    ? await client.guilds.fetch(guildId)
    : client.guilds.cache.first();
  if (!guild) {
    throw new Error(guildId ? `Guild ${guildId} not found for the Setup bot.` : 'The Setup bot is not in any guild yet — invite it with Administrator first.');
  }
  const full = await guild.fetch();
  log.info(`applying /setup plan in ${full.name} (${full.id})`);
  const { plan, result, protection, hardening, posted, invite } = await runSetup(full, {
    botClientIds,
    inviteBots: true,
    appliedBy: { id: 'cli', tag: 'npm run apply-setup' }
  });
  console.log(JSON.stringify({
    guild: { id: full.id, name: full.name },
    inviteUrl: invite?.url || null,
    stats: plan.stats,
    rolesCreated: result.rolesCreated,
    rolesExisting: result.rolesExisting,
    categoriesCreated: result.categoriesCreated,
    categoriesExisting: result.categoriesExisting,
    categoriesAdopted: result.categoriesAdopted,
    channelsCreated: result.channelsCreated,
    channelsAdopted: result.channelsAdopted,
    channelsUpdated: result.channelsUpdated,
    botsAssigned: result.botsAssigned,
    automod: protection,
    hardening,
    panels: Object.fromEntries(Object.entries(posted.panels || {}).map(([k, v]) => [k, { channelId: v.channelId, messageId: v.messageId, edited: !!v.edited }])),
    errors: [...result.errors, ...protection.errors, ...posted.errors],
    warnings: [...result.warnings, ...protection.errors, ...posted.errors]
  }, null, 2));
  if (result.errors.length || posted.errors.length || protection.errors.length || hardening.errors.length) process.exitCode = 1;
} catch (e) {
  log.error('apply-setup failed:', e);
  process.exitCode = 1;
} finally {
  await client.destroy();
}
