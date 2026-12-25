/**
 * KRYNEX Update Feed Bot — announces every new signed KRYNEX release in your
 * Discord channel with version, changelog and a single website button —
 * loader downloads are never linked directly from Discord.
 *
 * It reads the exact public manifest KRYNEX itself uses and never needs the
 * private signing key. Channel is taken from DISCORD_UPDATE_CHANNEL_ID or, if
 * unset, from data/setup-result.json written by the Setup bot's /setup.
 */
import {
  Client, Events, GatewayIntentBits, SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder
} from 'discord.js';
import { dataPath, env, envBool, envInt, loadEnv, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { deployCommands, tokenLooksValid } from '../shared/deploy.js';
import { backoffMs } from '../shared/http.js';
import { shortVersion, siteUrl } from '../shared/manifest.js';
import { loadSetupResult, resolveChannel } from '../shared/setupResult.js';
import { EMBED_COLOR, checkAndAnnounce, fetchManifest, fmtDate, fmtSize } from './core.js';

loadEnv();
const log = makeLogger('update-bot');
const TOKEN = env('DISCORD_UPDATE_BOT_TOKEN');
const CLIENT_ID = env('DISCORD_UPDATE_CLIENT_ID') || env('UPDATE_BOT_CLIENT_ID') || env('DISCORD_CLIENT_ID');
const POLL_SECONDS = Math.max(30, Math.min(3600, envInt('UPDATE_POLL_INTERVAL_SECONDS', 120)));
const ANNOUNCE_ON_START = envBool('KRYNEX_ANNOUNCE_ON_START', true);

const commands = [
  new SlashCommandBuilder()
    .setName('check-update')
    .setDescription('Fetch the signed manifest and post the latest KRYNEX release to the update channel now.')
    .addBooleanOption(o => o.setName('ping').setDescription('Mention the Updates role in the post'))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('release-status')
    .setDescription('Show the latest signed KRYNEX release and the update channel currently used.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
].map(c => c.toJSON());

const state = new JsonStore(dataPath('update-bot-state.json'), {
  lastAnnouncedVersion: '',
  announcedVersions: {},
  lastCheckAt: '',
  lastError: ''
});

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

function resolveUpdateChannel() {
  return Promise.resolve(resolveChannel('DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates', 'DISCORD_UPDATES_ROLE_ID', 'Updates'));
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
    const res = await checkAndAnnounce({
      client, store: state, log, resolveChannel: resolveUpdateChannel,
      announceOnStart: ANNOUNCE_ON_START
    });
    failures = 0;
    if (res.status === 'announced') log.info(`new release handled: ${res.version}`);
    else if (res.status === 'no-channel') log.warn(`release ${res.version} detected, but no usable update channel is configured yet`);
    else if (res.status === 'skipped') log.info(`baseline set to KRYNEX ${res.version}`);
    else log.debug?.(`KRYNEX ${res.version} is current`);
  } catch (e) {
    failures++;
    const msg = e && e.message ? e.message : String(e);
    state.set('lastError', msg);
    log.warn(`check failed (${failures}): ${msg}`);
  } finally {
    polling = false;
    const wait = failures > 0 ? backoffMs(failures, Math.max(5000, POLL_SECONDS * 1000), 15 * 60 * 1000) : POLL_SECONDS * 1000;
    schedule(wait);
  }
}

function postedLink(res) {
  const guildId = res.guildId || guildForCommands();
  const channelId = res.channelId || state.get('lastChannelId', '');
  if (channelId && res.messageId) return `<#${channelId}>`;
  return channelId ? `<#${channelId}>` : 'the update channel';
}

client.once(Events.ClientReady, async () => {
  log.info(`logged in as ${client.user.tag} · poll every ${POLL_SECONDS}s · announce on start: ${ANNOUNCE_ON_START}`);
  const ch = await resolveUpdateChannel();
  if (ch) log.info(`update channel: ${ch.id} (${ch.source})${ch.roleId ? ` · pinging role ${ch.roleId}` : ' · no ping role'}`);
  else log.warn('no update channel yet — run /setup with the Setup bot, or set DISCORD_UPDATE_CHANNEL_ID');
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
    if (interaction.commandName === 'check-update') await handleCheck(interaction);
    else if (interaction.commandName === 'release-status') await handleStatus(interaction);
  } catch (e) {
    log.error(`/${interaction.commandName} failed:`, e);
    try {
      const payload = { content: `Something went wrong: ${e && e.message ? e.message : e}` };
      if (interaction.deferred || interaction.replied) await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
      else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
    } catch { /* ignore */ }
  }
});

async function handleCheck(interaction) {
  const me = interaction.guild?.members?.me;
  if (me && !me.permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    await interaction.reply({ content: 'I need View Channels, Send Messages and Embed Links in the update channel before I can post.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const ping = interaction.options.getBoolean('ping') === true;
  try {
    const res = await checkAndAnnounce({
      client, store: state, log, resolveChannel: resolveUpdateChannel,
      force: true, ping, manual: true, announceOnStart: true
    });
    if (res.status === 'announced') {
      const guildId = interaction.guildId || guildForCommands();
      const link = res.channelId && res.messageId ? `https://discord.com/channels/${guildId}/${res.channelId}/${res.messageId}` : '';
      await interaction.editReply({
        content: `Posted **KRYNEX ${res.version}** to <#${res.channelId}>.${link ? ` [Jump to message](${link})` : ''}`
      });
    } else if (res.status === 'no-channel') {
      await interaction.editReply({
        content: `I found **KRYNEX ${res.version}**, but no usable update channel is configured. Run \`/setup\` with the Setup bot or set \`DISCORD_UPDATE_CHANNEL_ID\` in \`.env\`.`
      });
    } else {
      await interaction.editReply({ content: `Release feed checked — KRYNEX **${res.version}** is current.` });
    }
  } catch (e) {
    await interaction.editReply({ content: `Could not post the update: ${e && e.message ? e.message : e}` });
  }
}

async function handleStatus(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let man;
  try { man = await fetchManifest(); }
  catch (e) { await interaction.editReply({ content: `Could not fetch the manifest: ${e && e.message ? e.message : e}` }); return; }

  const ch = await resolveUpdateChannel();
  const notes = Array.isArray(man.notes) ? man.notes.filter(Boolean) : [];
  const announced = state.get('announcedVersions', {}) || {};
  const latestAnnounce = Object.entries(announced).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)))[0];
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLOR)
    .setTitle(`KRYNEX ${man.version} · release status`)
    .setURL(siteUrl())
    .setDescription(notes.length ? notes.map(n => `• ${String(n).slice(0, 300)}`).join('\n').slice(0, 1500) : 'No changelog lines in the manifest.')
    .addFields(
      { name: 'Version', value: `\`${man.version}\` · v${shortVersion(man.version)}`, inline: true },
      { name: 'Published', value: fmtDate(man.publishedAt) || '—', inline: true },
      { name: 'Size', value: fmtSize(man.size), inline: true },
      { name: 'Update channel', value: ch ? `<#${ch.id}> · source: ${ch.source}${ch.roleId ? ` · ping <@&${ch.roleId}>` : ''}` : 'Not configured — run `/setup` or set `DISCORD_UPDATE_CHANNEL_ID`', inline: false },
      { name: 'Last posted by this bot', value: latestAnnounce ? `**${latestAnnounce[0]}** · ${fmtDate(latestAnnounce[1].at)} · <#${latestAnnounce[1].channelId}>` : 'Nothing posted yet', inline: false },
      { name: 'Polling', value: `Every ${POLL_SECONDS}s · announce on start: ${ANNOUNCE_ON_START ? 'yes' : 'no'} · failures since start: ${failures}`, inline: false },
      { name: 'Links', value: `[Website](${siteUrl()}) — all downloads and access go through the site.`, inline: false }
    )
    .setFooter({ text: 'Signed release channel · update bot only reads the public manifest' });
  await interaction.editReply({ embeds: [embed] });
}

client.on(Events.Error, e => log.error('client error:', e));
client.on(Events.Warn, m => log.warn(m));
client.on(Events.ChannelDelete, ch => {
  if (ch && String(ch.id) === String(state.get('lastChannelId', ''))) {
    log.warn(`update channel ${ch.id} was deleted — waiting for a new channel via /setup or DISCORD_UPDATE_CHANNEL_ID`);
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

if (!tokenLooksValid(TOKEN) || TOKEN === 'PASTE_UPDATE_BOT_TOKEN_HERE') {
  log.error('DISCORD_UPDATE_BOT_TOKEN is missing or looks invalid. Copy .env.example to .env and fill in the Update Feed bot token.');
  process.exit(1);
}
client.login(TOKEN).catch(e => {
  log.error('login failed:', e && e.message ? e.message : e);
  process.exit(1);
});
