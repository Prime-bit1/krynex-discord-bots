/**
 * KRYNEX Moderation — the everyday staff toolkit built into the main bot:
 * /ban, /ipban (+ /unban, /banlist, /ipban-list), /kick, /timeout, /warn,
 * /warnings, /delwarn, /purge, /slowmode, /lock, /unlock, /hide, /unhide,
 * /nick, /role, /userinfo, /serverinfo and /help.
 *
 * Every action is permission-checked, hierarchy-checked, logged to the
 * #mod-logs channel from /setup and written to the local moderation store.
 */
import {
  EmbedBuilder, Events, MessageFlags, OverwriteType, PermissionFlagsBits,
  SlashCommandBuilder
} from 'discord.js';
import { dataPath, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { fmtDuration } from './community.js';

const log = makeLogger('moderation');
const PF = PermissionFlagsBits;
const warnStore = new JsonStore(dataPath('moderation-store.json'), { nextId: 1, warnings: {} });
const ipStore = new JsonStore(dataPath('ip-bans.json'), { entries: {} });

export const MOD_COLORS = { danger: 0xf87171, warn: 0xfbbf24, ok: 0x34d399, info: 0x38bdf8, brand: 0x8b5cf6 };

function errText(e) {
  return e && e.message ? e.message : String(e);
}

function trimReason(reason, actorTag) {
  const base = String(reason || 'No reason provided').trim() || 'No reason provided';
  return `${base} | by ${actorTag}`.slice(0, 500);
}

function parseDurationMs(text, fallbackSeconds = 0) {
  const s = String(text || '').trim();
  const m = /^(\d+)\s*(s|m|h|d)$/i.exec(s);
  if (m) {
    const n = Number(m[1]);
    const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
    return n * mult * 1000;
  }
  const n = Number(s);
  if (Number.isFinite(n) && n > 0) return n * 1000;
  return fallbackSeconds ? fallbackSeconds * 1000 : 0;
}

function canManage(interaction, perm) {
  const perms = interaction.memberPermissions;
  if (perms && typeof perms.has === 'function') return perms.has(perm);
  const m = interaction.member;
  return !!(m && m.permissions && typeof m.permissions.has === 'function' && m.permissions.has(perm));
}

async function replyEphemeral(interaction, content, extra = {}) {
  const text = content || undefined;
  const body = { allowedMentions: { parse: [] }, ...extra };
  if (text) body.content = text;
  if (interaction.deferred || interaction.replied) {
    if (text) body.content = text;
    return interaction.editReply(body);
  }
  return interaction.reply({ ...body, flags: MessageFlags.Ephemeral });
}

async function modLog(guild, embed) {
  try {
    let ch = null;
    const saved = loadSetupResult();
    for (const key of ['modLogs', 'ticketLogs']) {
      const chId = saved?.channels?.[key];
      if (!chId) continue;
      ch = guild.channels.cache.get(chId) || await guild.channels.fetch(chId).catch(() => null);
      if (ch?.isTextBased?.()) break;
      ch = null;
    }
    if (!ch) {
      ch = guild.channels.cache.find(c =>
        c.isTextBased?.() && ['mod-logs', 'ticket-logs'].includes(String(c.name || '').replace(/^[^A-Za-z0-9]+/, '').trim().toLowerCase())
      ) || null;
    }
    if (!ch) return;
    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
  } catch (e) {
    log.warn('mod log failed:', errText(e));
  }
}

function actionEmbed(color, title, lines) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(lines.filter(Boolean).join('\n'))
    .setTimestamp()
    .setFooter({ text: 'KRYNEX · Moderation' });
}

async function resolveActor(interaction) {
  const guild = interaction.guild;
  const actor = (interaction.member && interaction.member.roles && interaction.member.roles.highest)
    ? interaction.member
    : await guild.members.fetch(interaction.user.id).catch(() => null);
  const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
  return { actor, me };
}

async function resolveTarget(interaction) {
  const user = interaction.options.getUser('user', true);
  const { actor, me } = await resolveActor(interaction);
  const guild = interaction.guild;
  const member = await guild.members.fetch(user.id).catch(() => null);
  if (user.id === interaction.client.user.id) return { error: '🤖 I cannot moderate myself.' };
  if (user.id === interaction.user.id) return { error: '🙃 You cannot moderate yourself.' };
  if (member) {
    const targetPos = member.roles?.highest?.position ?? 0;
    const actorPos = actor?.roles?.highest?.position ?? 0;
    const mePos = me?.roles?.highest?.position ?? 0;
    if (member.id === guild.ownerId) return { error: '👑 The server owner cannot be moderated.' };
    if (actor && actor.id !== guild.ownerId && actorPos <= targetPos) {
      return { error: `🛡️ You cannot moderate **${user.tag}** because their highest role is not below yours.` };
    }
    if (me && mePos <= targetPos) {
      return { error: `🛡️ I cannot moderate **${user.tag}** because their highest role is above my role. Move my role higher and try again.` };
    }
  }
  return { user, member, actor, me };
}

// ── commands ─────────────────────────────────────────────────────────────

export const moderationCommands = [
  new SlashCommandBuilder().setName('ban').setDescription('🔨 Ban a member from the server.')
    .addUserOption(o => o.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the ban').setRequired(false).setMaxLength(400))
    .addIntegerOption(o => o.setName('delete_days').setDescription('Delete their recent messages (0-7 days)').setMinValue(0).setMaxValue(7).setRequired(false))
    .setDefaultMemberPermissions(PF.BanMembers),
  new SlashCommandBuilder().setName('ipban').setDescription('🚫 Ban a member + internal alt-watch record (bots cannot see real IPs).')
    .addUserOption(o => o.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the ban').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.BanMembers),
  new SlashCommandBuilder().setName('ipban-list').setDescription('📋 Show internal IP-ban / alt-watch records.')
    .setDefaultMemberPermissions(PF.BanMembers),
  new SlashCommandBuilder().setName('unban').setDescription('🔓 Unban a user and clear their internal alt-watch record.')
    .addStringOption(o => o.setName('user_id').setDescription('User ID to unban').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the unban').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.BanMembers),
  new SlashCommandBuilder().setName('banlist').setDescription('📜 Show banned users on this server.')
    .setDefaultMemberPermissions(PF.BanMembers),
  new SlashCommandBuilder().setName('kick').setDescription('👢 Kick a member from the server.')
    .addUserOption(o => o.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the kick').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.KickMembers),
  new SlashCommandBuilder().setName('timeout').setDescription('⏳ Time out a member (e.g. 10m, 1h, 7d).')
    .addUserOption(o => o.setName('user').setDescription('Member to time out').setRequired(true))
    .addStringOption(o => o.setName('duration').setDescription('Duration: 30s, 10m, 1h, 7d (max 28d)').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the timeout').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.ModerateMembers),
  new SlashCommandBuilder().setName('untimeout').setDescription('🔓 Remove a timeout from a member.')
    .addUserOption(o => o.setName('user').setDescription('Member to untimeout').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.ModerateMembers),
  new SlashCommandBuilder().setName('warn').setDescription('⚠️ Warn a member and save it to their record.')
    .addUserOption(o => o.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption(o => o.setName('reason').setDescription('Reason for the warning').setRequired(true).setMaxLength(400))
    .setDefaultMemberPermissions(PF.ModerateMembers),
  new SlashCommandBuilder().setName('warnings').setDescription('📋 Show the warnings of a member.')
    .addUserOption(o => o.setName('user').setDescription('Member to inspect').setRequired(true))
    .setDefaultMemberPermissions(PF.ModerateMembers),
  new SlashCommandBuilder().setName('delwarn').setDescription('🗑️ Remove one warning from a member.')
    .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
    .addIntegerOption(o => o.setName('warning_id').setDescription('Warning ID (see /warnings)').setRequired(true).setMinValue(1))
    .setDefaultMemberPermissions(PF.ModerateMembers),
  new SlashCommandBuilder().setName('purge').setDescription('🧹 Delete recent messages in this channel.')
    .addIntegerOption(o => o.setName('amount').setDescription('How many messages (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption(o => o.setName('user').setDescription('Only delete messages from this user').setRequired(false))
    .setDefaultMemberPermissions(PF.ManageMessages),
  new SlashCommandBuilder().setName('slowmode').setDescription('🐌 Set slowmode for a channel (0 = off).')
    .addIntegerOption(o => o.setName('seconds').setDescription('Slowmode in seconds (0-21600)').setRequired(true).setMinValue(0).setMaxValue(21600))
    .addChannelOption(o => o.setName('channel').setDescription('Channel (default: current channel)').setRequired(false))
    .setDefaultMemberPermissions(PF.ManageChannels),
  new SlashCommandBuilder().setName('lock').setDescription('🔒 Lock a channel so members cannot send messages.')
    .addChannelOption(o => o.setName('channel').setDescription('Channel (default: current channel)').setRequired(false))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.ManageChannels),
  new SlashCommandBuilder().setName('unlock').setDescription('🔓 Unlock a channel again.')
    .addChannelOption(o => o.setName('channel').setDescription('Channel (default: current channel)').setRequired(false))
    .setDefaultMemberPermissions(PF.ManageChannels),
  new SlashCommandBuilder().setName('hide').setDescription('🙈 Hide a channel from members.')
    .addChannelOption(o => o.setName('channel').setDescription('Channel (default: current channel)').setRequired(false))
    .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false).setMaxLength(400))
    .setDefaultMemberPermissions(PF.ManageChannels),
  new SlashCommandBuilder().setName('unhide').setDescription('👁️ Make a hidden channel visible again.')
    .addChannelOption(o => o.setName('channel').setDescription('Channel (default: current channel)').setRequired(false))
    .setDefaultMemberPermissions(PF.ManageChannels),
  new SlashCommandBuilder().setName('nick').setDescription('✏️ Change or clear a member nickname.')
    .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
    .addStringOption(o => o.setName('nickname').setDescription('New nickname (leave empty to reset)').setRequired(false).setMaxLength(32))
    .setDefaultMemberPermissions(PF.ManageNicknames),
  new SlashCommandBuilder().setName('role').setDescription('🎭 Add or remove a role from a member.')
    .addUserOption(o => o.setName('user').setDescription('Member').setRequired(true))
    .addRoleOption(o => o.setName('role').setDescription('Role to add or remove').setRequired(true))
    .addStringOption(o => o.setName('action').setDescription('Add or remove').setRequired(true)
      .addChoices({ name: '➕ Add role', value: 'add' }, { name: '➖ Remove role', value: 'remove' }))
    .setDefaultMemberPermissions(PF.ManageRoles),
  new SlashCommandBuilder().setName('userinfo').setDescription('👤 Show information about a user.')
    .addUserOption(o => o.setName('user').setDescription('User (default: you)').setRequired(false)),
  new SlashCommandBuilder().setName('serverinfo').setDescription('🏠 Show information about this server.'),
  new SlashCommandBuilder().setName('help').setDescription('📚 Show every KRYNEX bot command.')
].map(c => c.toJSON());

export const MOD_COMMANDS = new Set([
  'ban', 'ipban', 'ipban-list', 'unban', 'banlist', 'kick', 'timeout', 'untimeout', 'warn', 'warnings', 'delwarn',
  'purge', 'slowmode', 'lock', 'unlock', 'hide', 'unhide', 'nick', 'role', 'userinfo', 'serverinfo', 'help'
]);

// ── handlers ─────────────────────────────────────────────────────────────

async function handleBan(interaction, { ip = false } = {}) {
  const perm = PF.BanMembers;
  if (!canManage(interaction, perm)) return replyEphemeral(interaction, '🛡️ You need **Ban Members** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  const reason = interaction.options.getString('reason') || (ip ? 'IP ban' : 'No reason provided');
  const days = ip ? 0 : (interaction.options.getInteger('delete_days') || 0);
  const auditReason = trimReason(`${ip ? 'IP ban: ' : ''}${reason}`, interaction.user.tag);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await interaction.guild.members.ban(target.user.id, { deleteMessageSeconds: days * 86400, reason: auditReason });
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not ban **${target.user.tag}**: ${errText(e)}`);
  }
  if (ip) {
    const entries = ipStore.data.entries || (ipStore.data.entries = {});
    entries[target.user.id] = {
      userId: target.user.id,
      username: target.user.username,
      reason,
      guildId: interaction.guild.id,
      bannedAt: new Date().toISOString(),
      bannedBy: { id: interaction.user.id, tag: interaction.user.tag }
    };
    ipStore.flush();
  }
  const title = ip ? '🚫 Ban + alt-watch recorded' : '🔨 Member banned';
  await replyEphemeral(interaction, `✅ ${ip ? 'Banned (alt-watch recorded)' : 'Banned'} **${target.user.tag}** (${target.user.id}).\n📄 Reason: ${reason}${ip ? '\n🗂️ Added to `/ipban-list` — Discord bots cannot see real IP addresses.' : ''}`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.danger, title, [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `📄 **Reason:** ${reason}`,
    ip ? '🗂️ **Type:** internal alt-watch record (no real IP data available to bots)' : null,
    days ? `🧹 **Messages deleted:** last ${days} day(s)` : null
  ]));
}

async function handleUnban(interaction) {
  if (!canManage(interaction, PF.BanMembers)) return replyEphemeral(interaction, '🛡️ You need **Ban Members** to use this.');
  const rawId = interaction.options.getString('user_id', true).trim();
  if (!/^\d{15,25}$/.test(rawId)) return replyEphemeral(interaction, '⚠️ Please provide a valid numeric user ID.');
  const reason = interaction.options.getString('reason') || 'No reason provided';
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let unbanned = false;
  try {
    await interaction.guild.bans.remove(rawId, trimReason(reason, interaction.user.tag));
    unbanned = true;
  } catch (e) {
    // Not on the Discord ban list (or unknown user) — still clear the local IP-ban record.
    log.debug?.(`unban ${rawId}: ${errText(e)}`);
  }
  const entries = ipStore.data.entries || {};
  const hadIp = !!entries[rawId];
  if (hadIp) { delete entries[rawId]; ipStore.flush(); }
  if (!unbanned && !hadIp) return replyEphemeral(interaction, `⚠️ **${rawId}** is not banned and has no IP-ban record.`);
  await replyEphemeral(interaction, `🔓 **${rawId}** was unbanned${hadIp ? ' and removed from the IP-ban list' : ''}.\n📄 Reason: ${reason}`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.ok, '🔓 User unbanned', [
    `👤 **User ID:** ${rawId}`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `📄 **Reason:** ${reason}`,
    hadIp ? '🗂️ IP-ban record cleared' : null
  ]));
}

async function handleKick(interaction) {
  if (!canManage(interaction, PF.KickMembers)) return replyEphemeral(interaction, '🛡️ You need **Kick Members** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  if (!target.member) return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not on this server.`);
  const reason = interaction.options.getString('reason') || 'No reason provided';
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await target.member.kick(trimReason(reason, interaction.user.tag));
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not kick **${target.user.tag}**: ${errText(e)}`);
  }
  await replyEphemeral(interaction, `👢 Kicked **${target.user.tag}**.\n📄 Reason: ${reason}`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.warn, '👢 Member kicked', [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `📄 **Reason:** ${reason}`
  ]));
}

async function handleTimeout(interaction) {
  if (!canManage(interaction, PF.ModerateMembers)) return replyEphemeral(interaction, '🛡️ You need **Timeout Members** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  if (!target.member) return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not on this server.`);
  const raw = interaction.options.getString('duration', true);
  const ms = parseDurationMs(raw);
  if (!ms || ms < 5000 || ms > 28 * 86400 * 1000) {
    return replyEphemeral(interaction, '⚠️ Invalid duration. Use e.g. `30s`, `10m`, `1h` or `7d` (max 28 days).');
  }
  const reason = interaction.options.getString('reason') || 'No reason provided';
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await target.member.disableCommunicationUntil(Date.now() + ms, trimReason(reason, interaction.user.tag));
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not time out **${target.user.tag}**: ${errText(e)}`);
  }
  const until = Math.floor((Date.now() + ms) / 1000);
  await replyEphemeral(interaction, `⏳ Timed out **${target.user.tag}** for **${fmtDuration(ms)}** (until <t:${until}:f>).\n📄 Reason: ${reason}`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.warn, '⏳ Member timed out', [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `⏱️ **Duration:** ${fmtDuration(ms)} · ends <t:${until}:f>`,
    `📄 **Reason:** ${reason}`
  ]));
}

async function handleUntimeout(interaction) {
  if (!canManage(interaction, PF.ModerateMembers)) return replyEphemeral(interaction, '🛡️ You need **Timeout Members** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  if (!target.member) return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not on this server.`);
  const reason = interaction.options.getString('reason') || 'No reason provided';
  if (!target.member.communicationDisabledUntilTimestamp || target.member.communicationDisabledUntilTimestamp <= Date.now()) {
    return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not timed out right now.`);
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    await target.member.disableCommunicationUntil(null, trimReason(reason, interaction.user.tag));
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not remove timeout from **${target.user.tag}**: ${errText(e)}`);
  }
  await replyEphemeral(interaction, `🔓 Timeout removed from **${target.user.tag}**.`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.ok, '🔓 Timeout removed', [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `📄 **Reason:** ${reason}`
  ]));
}

function warningList(guildId, userId) {
  const all = warnStore.data.warnings || {};
  const key = `${guildId}:${userId}`;
  return Array.isArray(all[key]) ? all[key] : [];
}

async function handleWarn(interaction) {
  if (!canManage(interaction, PF.ModerateMembers)) return replyEphemeral(interaction, '🛡️ You need **Timeout Members** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  const reason = interaction.options.getString('reason', true).trim();
  const guildId = interaction.guild.id;
  const key = `${guildId}:${target.user.id}`;
  if (!warnStore.data.warnings) warnStore.data.warnings = {};
  const list = Array.isArray(warnStore.data.warnings[key]) ? warnStore.data.warnings[key] : [];
  const id = Number(warnStore.data.nextId) || 1;
  warnStore.data.nextId = id + 1;
  const entry = { id, reason, moderatorId: interaction.user.id, moderatorTag: interaction.user.tag, createdAt: new Date().toISOString() };
  list.push(entry);
  warnStore.data.warnings[key] = list;
  warnStore.flush();
  await replyEphemeral(interaction, `⚠️ Warned **${target.user.tag}** · warning **#${id}** (${list.length} total).\n📄 Reason: ${reason}`);
  if (target.user && typeof target.user.send === 'function') {
    await target.user.send({ embeds: [actionEmbed(MOD_COLORS.warn, `⚠️ You received a warning in ${interaction.guild.name}`, [
      `📄 **Reason:** ${reason}`,
      `🔢 **Warning:** #${id} · ${list.length} total`,
      'Please re-read the server rules so this does not happen again.'
    ])] }).catch(() => {});
  }
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.warn, '⚠️ Member warned', [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `🔢 **Warning:** #${id} · ${list.length} total`,
    `📄 **Reason:** ${reason}`
  ]));
}

async function handleWarnings(interaction) {
  if (!canManage(interaction, PF.ModerateMembers)) return replyEphemeral(interaction, '🛡️ You need **Timeout Members** to use this.');
  const user = interaction.options.getUser('user', true);
  const list = warningList(interaction.guild.id, user.id);
  if (!list.length) return replyEphemeral(interaction, `✅ **${user.tag}** has no warnings.`);
  const lines = list.slice(-12).map(w => `**#${w.id}** · <t:${Math.floor(Date.parse(w.createdAt) / 1000)}:d> · by <@${w.moderatorId}> — ${w.reason}`);
  const embed = new EmbedBuilder().setColor(MOD_COLORS.warn).setTitle(`⚠️ Warnings · ${user.tag}`)
    .setDescription(lines.join('\n')).setFooter({ text: `KRYNEX · ${list.length} warning(s) total` });
  return replyEphemeral(interaction, `**${user.tag}** has **${list.length}** warning(s).`, { embeds: [embed] });
}

async function handleDelwarn(interaction) {
  if (!canManage(interaction, PF.ModerateMembers)) return replyEphemeral(interaction, '🛡️ You need **Timeout Members** to use this.');
  const user = interaction.options.getUser('user', true);
  const id = interaction.options.getInteger('warning_id', true);
  const key = `${interaction.guild.id}:${user.id}`;
  const list = warningList(interaction.guild.id, user.id);
  const idx = list.findIndex(w => Number(w.id) === id);
  if (idx < 0) return replyEphemeral(interaction, `⚠️ Warning **#${id}** was not found for **${user.tag}**.`);
  list.splice(idx, 1);
  warnStore.data.warnings[key] = list;
  warnStore.flush();
  await replyEphemeral(interaction, `🗑️ Removed warning **#${id}** from **${user.tag}** (${list.length} left).`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.info, '🗑️ Warning removed', [
    `👤 **User:** ${user.tag} (<@${user.id}>)`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `🔢 **Warning:** #${id} · ${list.length} left`
  ]));
}

const FOURTEEN_DAYS_MS = 14 * 86400 * 1000;
const PURGE_MAX_BATCHES = 6;

/**
 * Collect up to `amount` messages from `channel`, optionally only from one
 * author. Walks newest→oldest in pages of 100 (bounded to PURGE_MAX_BATCHES)
 * and skips messages Discord will not bulk-delete (>14 days). Pure over a
 * discord.js channel's messages.fetch() so it can be unit-tested.
 */
export async function collectPurgeable(channel, amount, user = null, now = Date.now()) {
  const want = Math.max(1, Math.min(100, Number(amount) || 1));
  const out = [];
  let before;
  for (let i = 0; i < (user ? PURGE_MAX_BATCHES : 1) && out.length < want; i++) {
    const fetched = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!fetched || fetched.size === 0) break;
    const list = typeof fetched.values === 'function' ? [...fetched.values()] : [];
    for (const m of list) {
      if (user && m.author?.id !== user.id) continue;
      if (now - Number(m.createdTimestamp || 0) >= FOURTEEN_DAYS_MS) continue;
      out.push(m);
      if (out.length >= want) break;
    }
    before = list.length ? list[list.length - 1].id : null;
    if (!before || list.length < 100) break;
  }
  return out;
}

async function handlePurge(interaction) {
  if (!canManage(interaction, PF.ManageMessages)) return replyEphemeral(interaction, '🛡️ You need **Manage Messages** to use this.');
  const channel = interaction.channel;
  if (!channel || typeof channel.bulkDelete !== 'function') return replyEphemeral(interaction, '⚠️ This channel does not support bulk delete.');
  const amount = interaction.options.getInteger('amount', true);
  const user = interaction.options.getUser('user');
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const toDelete = await collectPurgeable(channel, amount, user);
    if (!toDelete.length) return replyEphemeral(interaction, '🧹 No deletable messages found (messages must be newer than 14 days).');
    const deleted = await channel.bulkDelete(toDelete, true);
    await replyEphemeral(interaction, `🧹 Deleted **${deleted.size}** message${deleted.size === 1 ? '' : 's'}${user ? ` from **${user.tag}**` : ''} in <#${channel.id}>.`);
    await modLog(interaction.guild, actionEmbed(MOD_COLORS.info, '🧹 Messages purged', [
      `📍 **Channel:** <#${channel.id}>`,
      `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
      `🧹 **Deleted:** ${deleted.size} message(s)${user ? ` from ${user.tag}` : ''}`
    ]));
  } catch (e) {
    await replyEphemeral(interaction, `❌ Could not purge: ${errText(e)}`);
  }
}

function pickChannel(interaction) {
  return interaction.options.getChannel('channel') || interaction.channel;
}

async function handleSlowmode(interaction) {
  if (!canManage(interaction, PF.ManageChannels)) return replyEphemeral(interaction, '🛡️ You need **Manage Channels** to use this.');
  const ch = pickChannel(interaction);
  const seconds = interaction.options.getInteger('seconds', true);
  if (!ch || typeof ch.edit !== 'function') return replyEphemeral(interaction, '⚠️ I cannot edit that channel.');
  try {
    await ch.edit({ rateLimitPerUser: seconds, reason: trimReason(`Slowmode ${seconds}s`, interaction.user.tag) });
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not set slowmode: ${errText(e)}`);
  }
  await replyEphemeral(interaction, seconds ? `🐌 Slowmode in <#${ch.id}> set to **${seconds}s**.` : `✅ Slowmode disabled in <#${ch.id}>.`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.info, seconds ? '🐌 Slowmode changed' : '🐌 Slowmode disabled', [
    `📍 **Channel:** <#${ch.id}>`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    `⏱️ **Slowmode:** ${seconds ? `${seconds}s` : 'off'}`
  ]));
}

/**
 * Channel access shortcuts that only touch the verified Member role (so they
 * never break the explicit category overwrites for staff or the hidden state
 * of unverified accounts):
 *   lock / unlock   → Member SendMessages false / true
 *   hide / unhide   → Member ViewChannel false / true
 */
export async function applyLockState(channel, guild, mode, reason, actorTag) {
  const memberRole = guild.roles.cache.find(r => r.name === 'Member' || /(?:\|\s*)?Member$/i.test(String(r.name || '').replace(/^[^\p{L}]+/u, '').trim()));
  if (!memberRole) throw new Error('Member role not found');
  const isHide = mode === 'hide' || mode === 'unhide';
  const key = isHide ? 'ViewChannel' : 'SendMessages';
  const value = mode === 'lock' || mode === 'hide' ? false : true;
  await channel.permissionOverwrites.edit(memberRole, { [key]: value }, {
    type: OverwriteType.Role,
    reason: trimReason(reason || `${mode} channel`, actorTag)
  });
  return { key, value, roleId: memberRole.id };
}

async function handleLockState(interaction, mode) {
  if (!canManage(interaction, PF.ManageChannels)) return replyEphemeral(interaction, '🛡️ You need **Manage Channels** to use this.');
  const ch = pickChannel(interaction);
  if (!ch || !ch.permissionOverwrites || typeof ch.permissionOverwrites.edit !== 'function') {
    return replyEphemeral(interaction, '⚠️ I cannot edit permissions in that channel.');
  }
  const reason = interaction.options.getString?.('reason') || '';
  try {
    await applyLockState(ch, interaction.guild, mode, reason, interaction.user.tag);
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not update <#${ch.id}>: ${errText(e)}`);
  }
  const text = mode === 'hide' ? `🙈 <#${ch.id}> is now hidden from members.`
    : mode === 'unhide' ? `👁️ <#${ch.id}> is visible again.`
      : mode === 'lock' ? `🔒 <#${ch.id}> is now locked.`
        : `🔓 <#${ch.id}> is unlocked.`;
  await replyEphemeral(interaction, text);
  const titles = { lock: '🔒 Channel locked', unlock: '🔓 Channel unlocked', hide: '🙈 Channel hidden', unhide: '👁️ Channel revealed' };
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.warn, titles[mode] || 'Channel updated', [
    `📍 **Channel:** <#${ch.id}>`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`,
    reason ? `📄 **Reason:** ${reason}` : null
  ]));
}

async function handleNick(interaction) {
  if (!canManage(interaction, PF.ManageNicknames)) return replyEphemeral(interaction, '🛡️ You need **Manage Nicknames** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  if (!target.member) return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not on this server.`);
  const nick = interaction.options.getString('nickname');
  try {
    await target.member.setNickname(nick || null, trimReason('Nickname change', interaction.user.tag));
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not change nickname: ${errText(e)}`);
  }
  await replyEphemeral(interaction, nick ? `✏️ Nickname of **${target.user.tag}** set to **${nick}**.` : `✏️ Nickname of **${target.user.tag}** cleared.`);
}

async function handleRole(interaction) {
  if (!canManage(interaction, PF.ManageRoles)) return replyEphemeral(interaction, '🛡️ You need **Manage Roles** to use this.');
  const target = await resolveTarget(interaction);
  if (target.error) return replyEphemeral(interaction, target.error);
  if (!target.member) return replyEphemeral(interaction, `⚠️ **${target.user.tag}** is not on this server.`);
  const role = interaction.options.getRole('role', true);
  const action = interaction.options.getString('action', true);
  const { actor, me } = target;
  const rolePos = role.position ?? 0;
  if (action === 'add' && (!me || (me.roles?.highest?.position ?? 0) <= rolePos)) {
    return replyEphemeral(interaction, `🛡️ I cannot assign **${role.name}** because it is not below my highest role.`);
  }
  if (actor && actor.id !== interaction.guild.ownerId && (actor.roles?.highest?.position ?? 0) <= rolePos) {
    return replyEphemeral(interaction, `🛡️ You cannot manage **${role.name}** because it is not below your highest role.`);
  }
  try {
    if (action === 'add') await target.member.roles.add(role, trimReason('Role added', interaction.user.tag));
    else await target.member.roles.remove(role, trimReason('Role removed', interaction.user.tag));
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not ${action} **${role.name}**: ${errText(e)}`);
  }
  await replyEphemeral(interaction, action === 'add' ? `➕ Gave **${role.name}** to **${target.user.tag}**.` : `➖ Removed **${role.name}** from **${target.user.tag}**.`);
  await modLog(interaction.guild, actionEmbed(MOD_COLORS.info, action === 'add' ? '➕ Role added' : '➖ Role removed', [
    `👤 **User:** ${target.user.tag} (<@${target.user.id}>)`,
    `🎭 **Role:** ${role.name}`,
    `🛡️ **Moderator:** ${interaction.user.tag} (<@${interaction.user.id}>)`
  ]));
}

async function handleBanList(interaction, { ip = false } = {}) {
  if (!canManage(interaction, PF.BanMembers)) return replyEphemeral(interaction, '🛡️ You need **Ban Members** to use this.');
  if (ip) {
    const all = Object.values(ipStore.data.entries || {}).filter(e => !e.guildId || e.guildId === interaction.guild.id);
    if (!all.length) return replyEphemeral(interaction, '📋 The IP-ban list is empty.');
    const lines = all.slice(-20).map(e => `**${e.username || 'unknown'}** (\`${e.userId}\`) · <t:${Math.floor(Date.parse(e.bannedAt) / 1000)}:R> · by <@${e.bannedBy?.id || '0'}> — ${e.reason}`);
    const embed = new EmbedBuilder().setColor(MOD_COLORS.danger).setTitle('🚫 IP-ban / alt-watch list').setDescription(lines.join('\n')).setFooter({ text: `KRYNEX · ${all.length} record(s) · internal list, not real IP data` });
    return replyEphemeral(interaction, '', { embeds: [embed] });
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const bans = await interaction.guild.bans.fetch({ limit: 50 });
    if (!bans.size) return replyEphemeral(interaction, '✅ Nobody is banned on this server.');
    const lines = [...bans.values()].slice(0, 25).map(b => `• **${b.user?.tag || b.user?.username || 'unknown'}** (\`${b.user?.id || '?'}\`) — ${b.reason || 'No reason'}`);
    const embed = new EmbedBuilder().setColor(MOD_COLORS.danger).setTitle('📜 Banned users').setDescription(lines.join('\n')).setFooter({ text: `KRYNEX · showing ${Math.min(25, bans.size)} of ${bans.size}` });
    return replyEphemeral(interaction, '', { embeds: [embed] });
  } catch (e) {
    return replyEphemeral(interaction, `❌ Could not fetch bans: ${errText(e)}`);
  }
}

async function handleUserInfo(interaction) {
  const user = interaction.options.getUser('user') || interaction.user;
  const member = await interaction.guild.members.fetch(user.id).catch(() => null);
  const ts = v => Math.floor(Number(v) / 1000);
  const embed = new EmbedBuilder().setColor(member?.displayColor || MOD_COLORS.brand).setTitle(`👤 ${user.tag}`)
    .setThumbnail(user.displayAvatarURL({ size: 128 }))
    .setDescription(member ? `<@${user.id}>` : '*Not a member of this server*')
    .addFields(
      { name: '🆔 User ID', value: `\`${user.id}\``, inline: true },
      { name: '🤖 Bot', value: user.bot ? 'yes' : 'no', inline: true },
      { name: '📅 Account created', value: `<t:${ts(user.createdTimestamp)}:f> (<t:${ts(user.createdTimestamp)}:R>)`, inline: false }
    );
  if (member) {
    embed.addFields(
      { name: '📥 Joined server', value: `<t:${ts(member.joinedTimestamp)}:f> (<t:${ts(member.joinedTimestamp)}:R>)`, inline: false },
      { name: '🎭 Highest role', value: member.roles.highest ? `<@&${member.roles.highest.id}>` : 'none', inline: true },
      { name: '🏷️ Display name', value: member.displayName || user.username, inline: true },
      { name: `🎟️ Roles (${Math.max(0, member.roles.cache.size - 1)})`, value: member.roles.cache.filter(r => r.id !== interaction.guild.id).map(r => `<@&${r.id}>`).slice(0, 20).join(' ') || 'none', inline: false }
    );
    if (member.communicationDisabledUntilTimestamp && member.communicationDisabledUntilTimestamp > Date.now()) {
      embed.addFields({ name: '⏳ Timed out until', value: `<t:${ts(member.communicationDisabledUntilTimestamp)}:f>`, inline: true });
    }
  }
  embed.setTimestamp().setFooter({ text: 'KRYNEX · User info' });
  return replyEphemeral(interaction, '', { embeds: [embed] });
}

async function handleServerInfo(interaction) {
  const g = interaction.guild;
  const ts = v => Math.floor(Number(v) / 1000);
  const embed = new EmbedBuilder().setColor(MOD_COLORS.brand).setTitle(`🏠 ${g.name}`)
    .setThumbnail(g.iconURL({ size: 128 }) || null)
    .addFields(
      { name: '🆔 Server ID', value: `\`${g.id}\``, inline: true },
      { name: '👑 Owner', value: g.ownerId ? `<@${g.ownerId}>` : 'unknown', inline: true },
      { name: '📅 Created', value: `<t:${ts(g.createdTimestamp)}:f> (<t:${ts(g.createdTimestamp)}:R>)`, inline: false },
      { name: '👥 Members', value: String(g.memberCount ?? g.members?.cache?.size ?? '—'), inline: true },
      { name: '💬 Channels', value: String(g.channels?.cache?.size ?? '—'), inline: true },
      { name: '🎭 Roles', value: String(g.roles?.cache?.size ?? '—'), inline: true },
      { name: '🚀 Boost level', value: `${g.premiumTier ?? 0} · ${g.premiumSubscriptionCount ?? 0} boost(s)`, inline: true },
      { name: '🛡️ Verification', value: String(g.verificationLevel ?? '—'), inline: true }
    )
    .setTimestamp().setFooter({ text: 'KRYNEX · Server info' });
  return replyEphemeral(interaction, '', { embeds: [embed] });
}

async function handleHelp(interaction) {
  const embed = new EmbedBuilder().setColor(MOD_COLORS.brand).setTitle('📚 KRYNEX Bot · Commands')
    .setDescription('Everything the KRYNEX bot can do on this server. Slash commands only — no prefix needed.')
    .addFields(
      { name: '🛡️ Moderation', value: [ '`/ban` 🔨 ban a member', '`/ipban` 🚫 ban + internal alt-watch record', '`/unban` 🔓 unban by ID', '`/banlist` 📜 server bans', '`/ipban-list` 📋 alt-watch records', '`/kick` 👢 kick a member', '`/timeout` ⏳ time out a member', '`/untimeout` 🔓 remove a timeout', '`/warn` ⚠️ warn a member', '`/warnings` 📋 view warnings', '`/delwarn` 🗑️ remove a warning' ].join('\n'), inline: false },
      { name: '🧹 Channels & members', value: [ '`/purge` 🧹 delete recent messages', '`/slowmode` 🐌 set slowmode', '`/lock` 🔒 lock a channel', '`/unlock` 🔓 unlock a channel', '`/hide` 🙈 hide a channel', '`/unhide` 👁️ reveal a channel', '`/nick` ✏️ change a nickname', '`/role` 🎭 add/remove a role', '`/userinfo` 👤 user details', '`/serverinfo` 🏠 server details' ].join('\n'), inline: false },
      { name: '🎉 Community', value: [ '`/giveaway start` 🎁 start a giveaway', '`/giveaway end` 🏁 end it now', '`/giveaway reroll` 🔄 pick new winners', '`/giveaway list` 📋 show giveaways' ].join('\n'), inline: false },
      { name: '🎫 Tickets & verification', value: [ '`/ticket-panel` 🎫 post the ticket menu', '`/verify-panel` ✅ post the verify button', '`/ticket-help` 🧰 staff ticket helper' ].join('\n'), inline: false },
      { name: '⚙️ Setup', value: [ '`/setup` 🚀 build / update the whole server', '`/setup preview:true` 👀 preview the plan', '`/setup-status` 📊 setup status' ].join('\n'), inline: false },
      { name: '🛡️ Security', value: [ '`/security status` 📊 protection status', '`/security report` 🚨 recent threats', '`/security lockdown` 🔒 lock the server', '`/security unlock` 🔓 lift lockdown', '`/security raid` ⚔️ raid mode on/off', '`/security quarantine` ⛔ strip roles + timeout', '`/security repair` 🧰 restore channels & overwrites' ].join('\n'), inline: false }
    )
    .setFooter({ text: 'KRYNEX · Prefix-free slash commands' });
  return replyEphemeral(interaction, '', { embeds: [embed] });
}

async function route(interaction) {
  const name = interaction.commandName;
  if (name === 'ban') return handleBan(interaction);
  if (name === 'ipban') return handleBan(interaction, { ip: true });
  if (name === 'ipban-list') return handleBanList(interaction, { ip: true });
  if (name === 'banlist') return handleBanList(interaction);
  if (name === 'unban') return handleUnban(interaction);
  if (name === 'kick') return handleKick(interaction);
  if (name === 'timeout') return handleTimeout(interaction);
  if (name === 'untimeout') return handleUntimeout(interaction);
  if (name === 'warn') return handleWarn(interaction);
  if (name === 'warnings') return handleWarnings(interaction);
  if (name === 'delwarn') return handleDelwarn(interaction);
  if (name === 'purge') return handlePurge(interaction);
  if (name === 'slowmode') return handleSlowmode(interaction);
  if (name === 'lock') return handleLockState(interaction, 'lock');
  if (name === 'unlock') return handleLockState(interaction, 'unlock');
  if (name === 'hide') return handleLockState(interaction, 'hide');
  if (name === 'unhide') return handleLockState(interaction, 'unhide');
  if (name === 'nick') return handleNick(interaction);
  if (name === 'role') return handleRole(interaction);
  if (name === 'userinfo') return handleUserInfo(interaction);
  if (name === 'serverinfo') return handleServerInfo(interaction);
  if (name === 'help') return handleHelp(interaction);
}

export function attachModeration(client) {
  client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand() || !MOD_COMMANDS.has(interaction.commandName)) return;
    try {
      await route(interaction);
    } catch (e) {
      log.error(`/${interaction.commandName} failed:`, e);
      try {
        const payload = { content: `Something went wrong: ${errText(e)}`, flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: payload.content });
        else await interaction.reply(payload);
      } catch { /* ignore */ }
    }
  });
}
