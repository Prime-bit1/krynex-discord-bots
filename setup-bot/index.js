/**
 * KRYNEX Setup Bot — /setup builds the complete Discord server in one go.
 *
 * /setup applies the whole plan immediately (roles, categories, channels,
 * permission overwrites, server protection, verification + ticket panels and
 * bot invites). It is safe to run again: everything is matched and reused.
 * Use `/setup preview:true` to inspect the plan without changing anything.
 */
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events,
  GatewayIntentBits, MessageFlags, PermissionFlagsBits, SlashCommandBuilder
} from 'discord.js';
import { env, envBool, loadEnv, makeLogger } from '../shared/env.js';
import { deployCommands, tokenLooksValid } from '../shared/deploy.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { isFounderOrAdmin } from '../shared/staff.js';
import { buildPlan, inviteUrl } from './plan.js';
import { COLORS } from './automation.js';
import { runSetup } from './run.js';
import { attachProtector, protectorCommands } from './protector.js';
import { attachCommunity, giveawayCommand } from './community.js';
import { attachModeration, moderationCommands } from './moderation.js';
import { attachSecurity, securityCommands, buildStatusEmbed } from './security.js';
import { attachDownloadGuard } from './download-guard.js';
import { attachGrowth, growthCommands } from './growth.js';

loadEnv();
const log = makeLogger('setup-bot');
const TOKEN = env('DISCORD_SETUP_BOT_TOKEN');
const CLIENT_ID = env('DISCORD_SETUP_CLIENT_ID') || env('DISCORD_CLIENT_ID');
const GUILD_ID = env('DISCORD_GUILD_ID');

const botClientIds = () => ({
  updateFeed: env('UPDATE_BOT_CLIENT_ID') || env('DISCORD_UPDATE_CLIENT_ID'),
  robloxWatch: env('ROBLOX_BOT_CLIENT_ID') || env('DISCORD_ROBLOX_CLIENT_ID')
});

const commands = [
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Build the KRYNEX server now: roles, channels, AutoMod, verify + tickets panels, bot invites.')
    .addBooleanOption(o => o.setName('preview').setDescription('Only show the plan without changing anything'))
    .addBooleanOption(o => o.setName('invite_bots').setDescription('Include invite links for the Update Feed and Roblox Watch bots (default: true)'))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('setup-status')
    .setDescription('Show the last /setup result and configured channels.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  giveawayCommand(),
  ...moderationCommands,
  ...protectorCommands,
  ...securityCommands,
  ...growthCommands
];

// ── embeds ────────────────────────────────────────────────────────────────

function fmtList(items, max = 14) {
  const list = [...(items || [])];
  if (!list.length) return '—';
  const head = list.slice(0, max).join(' · ');
  return list.length > max ? `${head} … +${list.length - max} more` : head;
}

function panelLine(panels, key, fallbackChannelId, label) {
  const p = panels?.[key];
  if (p?.channelId) return `**${label}** in <#${p.channelId}>`;
  return fallbackChannelId ? `**${label}** in <#${fallbackChannelId}>` : null;
}

function planEmbed(plan) {
  const byCategory = new Map();
  for (const c of plan.channels) {
    const arr = byCategory.get(c.category) || [];
    arr.push(`#${c.name}`);
    byCategory.set(c.category, arr);
  }
  const channelTree = plan.categories
    .map(cat => `**${cat.name}** — ${fmtList(byCategory.get(cat.key), 20)}`)
    .join('\n');
  return new EmbedBuilder()
    .setColor(COLORS.brand)
    .setTitle('KRYNEX server setup · preview')
    .setDescription([
      'Nothing has been changed yet. Run `/setup` without `preview` to apply this plan.',
      '',
      `**Roles (${plan.roles.length})** — ${plan.roles.map(r => r.displayName || r.name).join(' · ')}`,
      '',
      channelTree,
      '',
      '**Categories & channels** — emoji separators: `emoji | NAME` for categories, voices and roles, `emoji｜name` for text channels (Discord strips ASCII `|` there). Every permission is set explicitly to ✅ allow or ❌ deny — no neutral dashes.',
      '**Protection & automation** — 4 AutoMod rules, hardened join verification + content filter, anti-raid & anti-nuke audit watcher with automatic role-strip/timeout and repair, anti-spam, welcome messages, honeypot, ticket system with transcripts and Verify.',
      '**Built-in bot suite** — 🎉 Giveaways, 21 moderation commands (/ban, /ipban, /kick, /timeout, /warn, /purge, /lock, /role …), 🛡️ /security lockdown/raid/quarantine/repair. See `/help`.',
      '**Existing content is never deleted.** Default text/voice categories are renamed and adopted when untouched.'
    ].join('\n'))
    .setFooter({ text: 'KRYNEX Setup · /setup' });
}

function resultEmbed(guild, plan, res, protection, posted, hardening = null) {
  const fields = [];
  const addedRoles = res.rolesCreated.length ? `new: ${fmtList(res.rolesCreated)}` : 'all already existed';
  fields.push({ name: `Roles · ${res.rolesCreated.length} created`, value: `${plan.roles.length} planned · ${addedRoles}${res.rolesReordered ? ' · hierarchy aligned' : ''}`, inline: false });
  const catBits = [
    res.categoriesCreated.length ? `${res.categoriesCreated.length} created` : null,
    res.categoriesAdopted.length ? `${res.categoriesAdopted.length} adopted (${res.categoriesAdopted.join(', ')})` : null,
    res.categoriesExisting.length ? `${res.categoriesExisting.length} reused` : null
  ].filter(Boolean).join(' · ') || '—';
  fields.push({ name: `Categories · ${res.categoriesCreated.length} created`, value: catBits, inline: false });
  const chBits = [
    res.channelsCreated.length ? `${res.channelsCreated.length} created` : null,
    res.channelsAdopted.length ? `${res.channelsAdopted.length} adopted` : null,
    res.channelsUpdated.length ? `${res.channelsUpdated.length} updated` : null
  ].filter(Boolean).join(' · ') || '—';
  fields.push({ name: `Channels · ${res.channelsCreated.length} created`, value: `${plan.channels.length} planned · ${chBits}`, inline: false });
  fields.push({
    name: 'Protection · AutoMod',
    value: [
      protection.created.length ? `enabled: ${fmtList(protection.created, 6)}` : null,
      protection.updated.length ? `refreshed: ${protection.updated.length} existing rules` : null,
      protection.errors.length ? `errors: ${protection.errors.length}` : null
    ].filter(Boolean).join(' · ') || '—',
    inline: false
  });
  if (hardening) {
    fields.push({
      name: 'Protection · Server hardening',
      value: hardening.changed.length
        ? `applied: ${hardening.changed.join(', ')}${hardening.notes?.length ? ` · note: ${hardening.notes[0]}` : ''}`
        : `verification level & explicit-content filter already hardened${hardening.notes?.length ? ` · note: ${hardening.notes[0]}` : ''}`,
      inline: false
    });
  }
  const panelBits = [
    panelLine(posted.panels, 'verify', res.channelIds.verify, 'Verify'),
    panelLine(posted.panels, 'tickets', res.channelIds.tickets, 'Tickets'),
    panelLine(posted.panels, 'rules', res.channelIds.rules, 'Rules'),
    panelLine(posted.panels, 'welcome', res.channelIds.welcome, 'Welcome'),
    panelLine(posted.panels, 'announcements', res.channelIds.announcements, 'Announcements'),
    panelLine(posted.panels, 'giveaways', res.channelIds.giveaways, 'Giveaways'),
    panelLine(posted.panels, 'commands', res.channelIds.commands, 'Commands'),
    'posted'
  ].filter(Boolean);
  fields.push({ name: 'Panels', value: panelBits.join(' · '), inline: false });
  if (res.botsAssigned.length) fields.push({ name: 'Bots role', value: `assigned to ${res.botsAssigned.join(', ')}`, inline: false });
  if (res.errors.length) fields.push({ name: `Errors · ${res.errors.length}`, value: fmtList(res.errors, 8).slice(0, 1024), inline: false });
  if (res.warnings.length || protection.errors.length || posted.errors.length) {
    fields.push({
      name: 'Warnings',
      value: fmtList([...res.warnings, ...protection.errors, ...posted.errors], 8).slice(0, 1024),
      inline: false
    });
  }
  const inviteBits = (plan.inviteLinks || []).map(b => `**${b.label}** — invite link below`).join(' · ');
  return new EmbedBuilder()
    .setColor(res.errors.length ? COLORS.warn : COLORS.ok)
    .setTitle(`KRYNEX server is ready · ${guild.name}`)
    .setDescription([
      'Setup applied. Roles, channels, permissions, AutoMod protection and panels are live.',
      '',
      '**Next:** press **Verify** to get Member, open a ticket, start a giveaway with `/giveaway start` and check `/help` for every moderation command.',
      inviteBits ? `\n${inviteBits}` : '\nAll bots and features are already configured — nothing else to add.'
    ].join('\n'))
    .addFields(fields)
    .setFooter({ text: 'KRYNEX Setup · safe to run again' });
}

function inviteRow(plan, guildId) {
  const links = plan.inviteLinks || [];
  if (!links.length) return null;
  return new ActionRowBuilder().addComponents(
    ...links.map(b => new ButtonBuilder()
      .setLabel(`Add ${b.label}`)
      .setStyle(ButtonStyle.Link)
      .setURL(inviteUrl(b.clientId, guildId)))
  );
}

// ── /setup ────────────────────────────────────────────────────────────────

async function handleSetup(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply({ content: 'Run `/setup` inside your Discord server.', flags: MessageFlags.Ephemeral });
    return;
  }
  const previewOnly = interaction.options.getBoolean('preview') === true;
  const withInvites = interaction.options.getBoolean('invite_bots') !== false;
  const guild = interaction.guild;
  const actor = await guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!isFounderOrAdmin(actor, guild)) {
    await interaction.reply({ content: '👑 Only Founder and Admin can run /setup.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const plan = buildPlan({ inviteBots: withInvites, botClientIds: botClientIds() });
  if (previewOnly) {
    const row = inviteRow(plan, guild.id);
    await interaction.editReply({ embeds: [planEmbed(plan)], components: row ? [row] : [] });
    return;
  }

  log.info(`/setup by ${interaction.user.tag} (${interaction.user.id}) in ${guild.name} (${guild.id}) — applying`);
  await interaction.editReply({
    embeds: [new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle('Building your KRYNEX server…')
      .setDescription('Creating roles, categories, channels, AutoMod rules and panels. This takes a few seconds — keep this window open.')]
  });

  try {
    const { plan, result: res, protection, hardening, posted, invite } = await runSetup(guild, {
      botClientIds: botClientIds(),
      inviteBots: withInvites,
      appliedBy: { id: interaction.user.id, tag: interaction.user.tag }
    });

    log.info(`setup applied: +${res.rolesCreated.length} roles, +${res.categoriesCreated.length} categories (adopted ${res.categoriesAdopted.length}), +${res.channelsCreated.length} channels (adopted ${res.channelsAdopted.length}); automod +${protection.created.length}; panels ${Object.keys(posted.panels || {}).length}; errors ${res.errors.length + protection.errors.length + posted.errors.length}`);
    for (const err of [...res.errors, ...protection.errors, ...posted.errors]) log.warn(`setup issue: ${err}`);

    const row = inviteRow(plan, guild.id);
    const embed = resultEmbed(guild, plan, res, protection, posted, hardening);
    if (invite?.url) {
      embed.addFields({ name: '🔗 Permanent server invite', value: invite.url, inline: false });
    }
    await interaction.editReply({
      embeds: [embed],
      components: row ? [row] : []
    });
  } catch (e) {
    log.error('/setup apply failed:', e);
    await interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.danger)
        .setTitle('Setup could not finish')
        .setDescription(`Something went wrong while building the server:\n\`\`\`\n${String(e && e.stack ? e.stack : e).slice(0, 1500)}\n\`\`\`\nMake sure the Setup bot has **Administrator** and its role is above the roles it should create, then run \`/setup\` again.`)]
    });
  }
}

// ── /setup-status ─────────────────────────────────────────────────────────

async function handleStatus(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply({ content: 'Run `/setup-status` inside your Discord server.', flags: MessageFlags.Ephemeral });
    return;
  }
  const stMember = await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!isFounderOrAdmin(stMember, interaction.guild)) {
    await interaction.reply({ content: '👑 Only Founder and Admin can view /setup-status.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const s = loadSetupResult();
  if (!s || s.guildId !== interaction.guildId) {
    await interaction.editReply({
      content: 'No setup has been applied in this server yet. Run `/setup` (or `/setup preview:true` to inspect the plan first).'
    });
    return;
  }
  const guild = interaction.guild;
  const roleNames = Object.entries(s.roles || {}).filter(([, id]) => guild.roles.cache.has(id)).map(([n]) => n);
  const channelLines = Object.entries(s.channels || {})
    .filter(([k]) => !k.startsWith('cat:'))
    .map(([k, id]) => `**${k}** <#${id}>`)
    .slice(0, 24);
  const embed = new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('📊 KRYNEX Setup · status')
    .setDescription(`Last applied ${s.appliedAt ? `<t:${Math.floor(new Date(s.appliedAt).getTime() / 1000)}:R>` : '—'}${s.appliedBy?.tag ? ` by ${s.appliedBy.tag}` : ''}.`)
    .addFields(
      { name: 'Roles', value: fmtList(roleNames, 20).slice(0, 1024) || '—', inline: false },
      { name: 'Channels', value: (channelLines.join(' · ') || '—').slice(0, 1024), inline: false },
      { name: 'Panels', value: fmtList(['verify', 'tickets', 'rules', 'welcome', 'announcements', 'giveaways', 'commands'].map(k => `${k}:${s.panels?.[k]?.messageId ? 'ok' : 'missing'}`), 10), inline: false },
      { name: 'Stats', value: `roles +${s.stats?.rolesCreated ?? 0} · categories +${s.stats?.categoriesCreated ?? 0} · channels +${s.stats?.channelsCreated ?? 0} · AutoMod ${s.stats?.automodRules ?? 0}`, inline: false },
      { name: 'Bot suite', value: '🎉 /giveaway · 🔨 21 moderation commands · 🛡️ /security (lockdown, raid, quarantine, repair) · 🎫 tickets · ✅ Verify · 🍯 honeypot — use `/help`.', inline: false }
    )
    .setFooter({ text: 'KRYNEX Setup · /setup-status' });
  const securityEmbed = await buildStatusEmbed(guild, interaction.client).catch(() => null);
  if (securityEmbed) embed.addFields(securityEmbed.data.fields?.slice(0, 3) || []);
  await interaction.editReply({ embeds: [embed.addFields({ name: 'Security', value: 'Use `/security status`, `/security report`, `/security lockdown`, `/security raid`, `/security quarantine` or `/security repair`.', inline: false })] });
}

const intents = [
  GatewayIntentBits.Guilds,
  GatewayIntentBits.GuildMessages,
  GatewayIntentBits.GuildModeration,
  GatewayIntentBits.GuildWebhooks,
  GatewayIntentBits.GuildInvites,
  GatewayIntentBits.GuildMessageReactions,
  GatewayIntentBits.AutoModerationConfiguration,
  GatewayIntentBits.AutoModerationExecution
];
// Join-rate/auto-role/welcome events require the privileged GuildMembers intent.
// Enable "Server Members Intent" in the Developer Portal, then set
// KRYNEX_ENABLE_GUILD_MEMBERS=true — the login fails otherwise.
if (envBool('KRYNEX_ENABLE_GUILD_MEMBERS', false)) intents.push(GatewayIntentBits.GuildMembers);
// Message text for the gateway anti-spam filter requires Message Content Intent.
if (envBool('KRYNEX_ENABLE_MESSAGE_CONTENT', false)) intents.push(GatewayIntentBits.MessageContent);

const client = new Client({ intents });

// Tickets, verification, honeypot, giveaways, moderation and security all run
// on this same gateway connection — no extra token.
attachProtector(client);
attachCommunity(client);
attachModeration(client);
attachSecurity(client);
attachDownloadGuard(client);
attachGrowth(client);

async function deploySlashCommands() {
  const guilds = [...client.guilds.cache.values()];
  if (guilds.length) {
    for (const guild of guilds) {
      try {
        await deployCommands({ token: TOKEN, clientId: CLIENT_ID || client.user.id, guildId: guild.id, commands, log });
      } catch (e) {
        log.warn(`slash command registration in guild ${guild.id} failed:`, e && e.message ? e.message : e);
      }
    }
    if (envBool('KRYNEX_DEPLOY_GLOBAL', false) || !GUILD_ID) {
      try {
        await deployCommands({ token: TOKEN, clientId: CLIENT_ID || client.user.id, guildId: null, commands, log });
      } catch (e) {
        log.warn('global slash command registration failed:', e && e.message ? e.message : e);
      }
    }
    return;
  }
  try {
    await deployCommands({
      token: TOKEN,
      clientId: CLIENT_ID || client.user.id,
      guildId: GUILD_ID || null,
      commands,
      log,
      deployGlobal: envBool('KRYNEX_DEPLOY_GLOBAL', false)
    });
  } catch (e) {
    log.error('slash command registration failed:', e);
  }
}

client.once(Events.ClientReady, async () => {
  log.info(`logged in as ${client.user.tag}`);
  await deploySlashCommands();
});

// Global commands can take up to an hour to appear; when invited to a server
// while online, register them there immediately so /setup is usable at once.
client.on(Events.GuildCreate, async guild => {
  if (!guild || !guild.id) return;
  log.info(`added to guild ${guild.name || guild.id} (${guild.id}) — registering slash commands`);
  try {
    await deployCommands({ token: TOKEN, clientId: CLIENT_ID || client.user.id, guildId: guild.id, commands, log });
  } catch (e) {
    log.warn('instant guild slash command registration failed (global commands still apply):', e && e.message ? e.message : e);
  }
  if (envBool('KRYNEX_SETUP_ON_JOIN', false)) {
    log.warn('KRYNEX_SETUP_ON_JOIN is set but auto-setup is disabled in code; run /setup manually so the owner confirms.');
  }
});

client.on(Events.InteractionCreate, async interaction => {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === 'setup') await handleSetup(interaction);
    else if (interaction.commandName === 'setup-status') await handleStatus(interaction);
  } catch (e) {
    log.error(`/${interaction.commandName} failed:`, e);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: `Setup error: ${e && e.message ? e.message : e}` });
      } else {
        await interaction.reply({ content: `Setup error: ${e && e.message ? e.message : e}`, flags: MessageFlags.Ephemeral });
      }
    } catch { /* ignore */ }
  }
});

process.on('unhandledRejection', e => log.error('unhandledRejection:', e));
process.on('uncaughtException', e => log.error('uncaughtException:', e));

if (!tokenLooksValid(TOKEN) || TOKEN === 'PASTE_SETUP_BOT_TOKEN_HERE') {
  log.error('DISCORD_SETUP_BOT_TOKEN is missing or looks invalid. Copy .env.example to .env and fill in the Setup bot token.');
  process.exit(1);
}
if (!CLIENT_ID) log.warn('DISCORD_SETUP_CLIENT_ID is not set — using the id from the logged-in bot user.');
client.login(TOKEN).catch(e => {
  log.error('login failed:', e && e.message ? e.message : e);
  process.exit(1);
});
