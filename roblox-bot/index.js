/**
 * KRYNEX Roblox Watch Bot — detects new Roblox WindowsPlayer deployments via
 * Roblox's public client-version API and announces each one in Discord.
 *
 * Channel: DISCORD_ROBLOX_CHANNEL_ID env or data/setup-result.json (written by
 * the Setup bot's /setup in #roblox-updates).
 */
import {
  Client, Events, GatewayIntentBits, SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder
} from 'discord.js';
import { dataPath, env, envBool, envInt, loadEnv, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { deployCommands, tokenLooksValid } from '../shared/deploy.js';
import { backoffMs } from '../shared/http.js';
import { loadSetupResult, resolveChannel } from '../shared/setupResult.js';
import { ROBLOX_COLOR, checkAndAnnounceRoblox, fetchRobloxVersion } from './core.js';

loadEnv();
const log = makeLogger('roblox-bot');
const TOKEN = env('DISCORD_ROBLOX_BOT_TOKEN');
const CLIENT_ID = env('DISCORD_ROBLOX_CLIENT_ID') || env('ROBLOX_BOT_CLIENT_ID') || env('DISCORD_CLIENT_ID');
const POLL_SECONDS = Math.max(30, Math.min(3600, envInt('ROBLOX_POLL_INTERVAL_SECONDS', 120)));
const ANNOUNCE_ON_START = envBool('ROBLOX_ANNOUNCE_ON_START', true);

const commands = [
  new SlashCommandBuilder()
    .setName('roblox-version')
    .setDescription('Check Roblox right now and post the current WindowsPlayer version to the Roblox updates channel.')
    .addBooleanOption(o => o.setName('ping').setDescription('Mention the Roblox role in the post'))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('roblox-status')
    .setDescription('Show the current Roblox WindowsPlayer version and the channel used by Roblox Watch.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
].map(c => c.toJSON());

const state = new JsonStore(dataPath('roblox-bot-state.json'), {
  lastVersion: '',
  lastUpload: '',
  previousVersion: '',
  announcedVersions: {},
  lastCheckAt: '',
  lastError: ''
});

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

function resolveRobloxChannel() {
  return Promise.resolve(resolveChannel('DISCORD_ROBLOX_CHANNEL_ID', 'robloxUpdates', 'DISCORD_ROBLOX_ROLE_ID', 'Roblox'));
}

function guildForCommands() {
  const direct = env('DISCORD_GUILD_ID');
  if (direct) return direct;
  const setup = loadSetupResult();
  return setup && setup.guildId ? String(setup.guildId) : '';
}

let timer = null;
let polling = false;
let failures = 0;

function schedule(ms) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; pollOnce(); }, ms);
  if (typeof timer.unref === 'function') timer.unref();
}

async function pollOnce() {
  if (polling) return;
  polling = true;
  try {
    const res = await checkAndAnnounceRoblox({
      client, store: state, log, resolveChannel: resolveRobloxChannel,
      announceOnStart: ANNOUNCE_ON_START
    });
    failures = 0;
    if (res.status === 'announced') log.info(`new Roblox build handled: ${res.version}`);
    else if (res.status === 'no-channel') log.warn(`Roblox ${res.version} detected, but no usable channel is configured yet`);
    else if (res.status === 'skipped') log.info(`baseline set to Roblox ${res.version}`);
    else log.debug?.(`Roblox ${res.version} is current`);
  } catch (e) {
    failures++;
    const msg = e && e.message ? e.message : String(e);
    state.set('lastError', msg);
    log.warn(`Roblox poll failed (${failures}): ${msg}`);
  } finally {
    polling = false;
    const wait = failures > 0 ? backoffMs(failures, Math.max(5000, POLL_SECONDS * 1000), 20 * 60 * 1000) : POLL_SECONDS * 1000;
    schedule(wait);
  }
}

client.once(Events.ClientReady, async () => {
  log.info(`logged in as ${client.user.tag} · poll every ${POLL_SECONDS}s · announce on start: ${ANNOUNCE_ON_START}`);
  const ch = await resolveRobloxChannel();
  if (ch) log.info(`Roblox updates channel: ${ch.id} (${ch.source})${ch.roleId ? ` · pinging role ${ch.roleId}` : ' · no ping role'}`);
  else log.warn('no Roblox updates channel yet — run /setup with the Setup bot, or set DISCORD_ROBLOX_CHANNEL_ID');
  try {
    await deployCommands({
      token: TOKEN,
      clientId: CLIENT_ID || client.user.id,
      guildId: guildForCommands() || null,
      commands, log,
      deployGlobal: envBool('KRYNEX_DEPLOY_GLOBAL', false)
    });
  } catch (e) {
    log.error('slash command registration failed (the bot still polls and posts):', e);
  }
  schedule(1500);
});

// Global commands can take up to an hour to show up; when the bot joins a
// server while online, register its commands there immediately.
client.on(Events.GuildCreate, async guild => {
  if (!guild || !guild.id) return;
  log.info(`added to guild ${guild.name || guild.id} (${guild.id}) — registering slash commands`);
  try {
    await deployCommands({ token: TOKEN, clientId: CLIENT_ID || client.user.id, guildId: guild.id, commands, log });
  } catch (e) {
    log.warn('instant guild slash command registration failed (global commands still apply):', e && e.message ? e.message : e);
  }
});

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === 'roblox-version') await handleVersion(interaction);
    else if (interaction.commandName === 'roblox-status') await handleStatus(interaction);
  } catch (e) {
    log.error(`/${interaction.commandName} failed:`, e);
    try {
      const payload = { content: `Something went wrong: ${e && e.message ? e.message : e}` };
      if (interaction.deferred || interaction.replied) await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
      else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    } catch { /* ignore */ }
  }
});

async function handleVersion(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const ping = interaction.options.getBoolean('ping') === true;
  try {
    const res = await checkAndAnnounceRoblox({
      client, store: state, log, resolveChannel: resolveRobloxChannel,
      force: true, ping, manual: true, announceOnStart: true
    });
    if (res.status === 'announced') {
      const guildId = interaction.guildId || guildForCommands();
      const link = res.channelId && res.messageId ? `https://discord.com/channels/${guildId}/${res.channelId}/${res.messageId}` : '';
      await interaction.editReply({
        content: `Posted **Roblox ${res.version}** (\`${res.info.upload || 'no deployment'}\`) to <#${res.channelId}>.${link ? ` [Jump to message](${link})` : ''}`
      });
    } else if (res.status === 'no-channel') {
      await interaction.editReply({
        content: `Current Roblox version is **${res.version}**, but no usable channel is configured. Run \`/setup\` or set \`DISCORD_ROBLOX_CHANNEL_ID\` in \`.env\`.`
      });
    } else {
      await interaction.editReply({ content: `Roblox **${res.version}** is already posted / current.` });
    }
  } catch (e) {
    await interaction.editReply({ content: `Could not post the Roblox update: ${e && e.message ? e.message : e}` });
  }
}

async function handleStatus(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let info;
  try { info = await fetchRobloxVersion(); }
  catch (e) { await interaction.editReply({ content: `Could not reach Roblox: ${e && e.message ? e.message : e}` }); return; }
  const ch = await resolveRobloxChannel();
  const embed = new EmbedBuilder()
    .setColor(ROBLOX_COLOR)
    .setTitle('Roblox Watch · status')
    .addFields(
      { name: 'Current WindowsPlayer', value: `\`${info.version}\``, inline: true },
      { name: 'Deployment', value: info.upload ? `\`${info.upload}\`` : '`—`', inline: true },
      { name: 'Announce channel', value: ch ? `<#${ch.id}> · source: ${ch.source}${ch.roleId ? ` · ping <@&${ch.roleId}>` : ''}` : 'Not configured — run `/setup` or set `DISCORD_ROBLOX_CHANNEL_ID`', inline: false },
      { name: 'Last Roblox build posted', value: state.get('lastVersion') ? `**${state.get('lastVersion')}**${state.get('lastUpload') ? ` · \`${state.get('lastUpload')}\`` : ''}${state.get('previousVersion') ? ` (previous: ${state.get('previousVersion')})` : ''}` : 'Nothing posted yet', inline: false },
      { name: 'Polling', value: `Every ${POLL_SECONDS}s · announce on start: ${ANNOUNCE_ON_START ? 'yes' : 'no'} · failures since start: ${failures}`, inline: false },
      { name: 'Source', value: `\`${info.source}\``, inline: false }
    )
    .setFooter({ text: 'Roblox Watch · public client-version API · independent of Roblox account' });
  await interaction.editReply({ embeds: [embed] });
}

client.on(Events.Error, e => log.error('client error:', e));
client.on(Events.Warn, m => log.warn(m));
client.on(Events.ChannelDelete, ch => {
  if (ch && String(ch.id) === String(state.get('lastChannelId', ''))) {
    log.warn(`Roblox updates channel ${ch.id} was deleted — waiting for a new channel via /setup or DISCORD_ROBLOX_CHANNEL_ID`);
    state.set('lastChannelId', '');
  }
});

async function shutdown(signal) {
  log.info(`${signal} received — saving state and shutting down`);
  if (timer) clearTimeout(timer);
  state.flush();
  try { await client.destroy(); } catch { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', e => log.error('unhandledRejection:', e));

if (!tokenLooksValid(TOKEN) || TOKEN === 'PASTE_ROBLOX_BOT_TOKEN_HERE') {
  log.error('DISCORD_ROBLOX_BOT_TOKEN is missing or looks invalid. Copy .env.example to .env and fill in the Roblox Watch bot token.');
  process.exit(1);
}
client.login(TOKEN).catch(e => {
  log.error('login failed:', e && e.message ? e.message : e);
  process.exit(1);
});
