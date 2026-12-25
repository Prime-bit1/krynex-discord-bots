/**
 * KRYNEX Protector core — ticket system, verification button and honeypot.
 *
 * Exports `attachProtector(client)` and `protectorCommands`; the Setup bot
 * runs these features on its existing gateway connection, so a server needs
 * no extra bot, token or invite for tickets, transcripts, Verify or honeypot.
 *
 * Uses only non-privileged intents: Guilds + GuildMessages. @everyone is
 * hidden from member channels, so new users must press Verify to get Member.
 */
import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, time
} from 'discord.js';
import fs from 'node:fs';
import path from 'node:path';
import { dataPath, envBool, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { TICKET_TYPES, HONEYPOT_NAME, matchKey } from '../setup-bot/plan.js';
import { buildTicketPanel, buildVerifyPanel } from '../setup-bot/automation.js';
import { announceWelcome, isLockedDown, securityConfig } from './security.js';
import { isFounderOrAdmin } from '../shared/staff.js';

const log = makeLogger('protector');
const COLORS = { brand: 0x8b5cf6, ok: 0x34d399, warn: 0xfbbf24, danger: 0xf87171, info: 0x38bdf8 };
const STAFF_ROLE_NAMES = ['Founder', 'Admin', 'Moderator', 'Support'];

const store = new JsonStore(dataPath('protector-state.json'), { tickets: {}, closed: [], counters: {} });
if (!store.data.tickets) store.data.tickets = {};
if (!store.data.counters) store.data.counters = {};

let saveTimer = null;
function saveStore() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { store.flush(); } catch (e) { log.warn('state save failed:', e?.message || e); }
  }, 250);
  if (typeof saveTimer.unref === 'function') saveTimer.unref();
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const errText = e => (e && e.message ? e.message : String(e));
const tickets = () => store.data.tickets;

function setupChannels() {
  return loadSetupResult()?.channels || {};
}

async function resolveGuildChannel(guild, key, fallbackName) {
  const saved = setupChannels()[key];
  if (saved) {
    const ch = guild.channels.cache.get(saved) || await guild.channels.fetch(saved).catch(() => null);
    if (ch) return ch;
  }
  if (fallbackName) {
    const want = lowerKey(fallbackName);
    const matches = c => matchKey(c.name).toLowerCase() === want && (typeof c.isTextBased !== 'function' || c.isTextBased());
    const cached = guild.channels.cache.find(matches);
    if (cached) return cached;
    const all = await guild.channels.fetch().catch(() => null);
    const list = all && typeof all.values === 'function' ? [...all.values()] : [];
    return list.find(matches) || null;
  }
  return null;
}

function lowerKey(name) {
  return String(name || '').trim().toLowerCase();
}

async function modLogsChannel(guild) {
  return (await resolveGuildChannel(guild, 'modLogs', 'mod-logs'))
    || (await resolveGuildChannel(guild, 'ticketLogs', 'ticket-logs'))
    || (await resolveGuildChannel(guild, 'staffChat', 'staff-chat'));
}

async function ticketLogsChannel(guild) {
  return (await resolveGuildChannel(guild, 'ticketLogs', 'ticket-logs'))
    || (await resolveGuildChannel(guild, 'modLogs', 'mod-logs'));
}

async function logMod(guild, embed, files = []) {
  try {
    const ch = await modLogsChannel(guild);
    if (!ch) return;
    await ch.send({ embeds: [embed], files, allowedMentions: { parse: [] } });
  } catch (e) {
    log.warn('mod-log post failed:', errText(e));
  }
}

function staffRoleIds(guild) {
  const fromSetup = loadSetupResult()?.roles || {};
  const ids = [];
  for (const name of STAFF_ROLE_NAMES) {
    const id = fromSetup[name] || guild.roles.cache.find(r => lowerKey(matchKey(r.name)) === lowerKey(name))?.id;
    if (id && guild.roles.cache.has(id)) ids.push(id);
  }
  return ids;
}

function isStaff(member) {
  if (!member) return false;
  if (member.id === member.guild.ownerId) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  const ids = new Set(staffRoleIds(member.guild));
  return member.roles.cache.some(r => ids.has(r.id));
}

function roleByName(guild, name) {
  const id = loadSetupResult()?.roles?.[name];
  return (id && guild.roles.cache.get(id)) || guild.roles.cache.find(r => lowerKey(matchKey(r.name)) === lowerKey(name)) || null;
}

function ticketType(key) {
  return TICKET_TYPES[key] || TICKET_TYPES.support;
}

// ── tickets ──────────────────────────────────────────────────────────────

async function openTicket(interaction) {
  const guild = interaction.guild;
  const type = ticketType(interaction.customId.split(':')[3]);
  const member = await guild.members.fetch(interaction.user.id);
  const existing = Object.entries(tickets()).find(([, t]) => t.userId === member.id && !t.closedAt);
  if (existing) {
    const ch = guild.channels.cache.get(existing[0]) || await guild.channels.fetch(existing[0]).catch(() => null);
    if (ch) {
      await interaction.reply({ content: `You already have an open ticket: <#${ch.id}>`, flags: MessageFlags.Ephemeral });
      return;
    }
    delete tickets()[existing[0]];
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const ticketsCat = await resolveGuildChannel(guild, 'cat:tickets', null)
    || guild.channels.cache.find(c => c.type === ChannelType.GuildCategory && lowerKey(matchKey(c.name)) === 'tickets');
  if (!ticketsCat) {
    await interaction.editReply({ content: 'Tickets are not configured yet — an admin needs to run `/setup` first.' });
    return;
  }
  const support = roleByName(guild, 'Support');
  const staffIds = [...new Set([...staffRoleIds(guild), ...(support ? [support.id] : [])])];
  const safeUser = member.user.username.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 18) || 'user';
  const num = (Number(store.data.counters.nextTicket) || 0) + 1;
  const name = `${type.channelPrefix}-${String(num).padStart(4, '0')}-${safeUser}`.slice(0, 90);

  const overwrites = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: member.id,
      allow: [
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions
      ]
    },
    {
      id: interaction.client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages
      ]
    }
  ];
  for (const id of staffIds) {
    if (id === interaction.client.user.id) continue;
    overwrites.push({
      id,
      allow: [
        PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageChannels
      ]
    });
  }

  let channel;
  try {
    channel = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: ticketsCat.id,
      topic: `krynex-ticket:${member.id}:${type.key}`,
      permissionOverwrites: overwrites,
      reason: `Ticket opened by ${member.user.tag}`
    });
  } catch (e) {
    log.error('ticket channel create failed:', e);
    await interaction.editReply({ content: `Could not create the ticket channel: ${errText(e)}` });
    return;
  }

  store.data.counters.nextTicket = num;
  tickets()[channel.id] = {
    userId: member.id, userTag: member.user.tag, type: type.key,
    openedAt: new Date().toISOString(), claimedBy: null
  };
  saveStore();

  const embed = new EmbedBuilder()
    .setColor(type.key === 'bug' ? COLORS.warn : type.key === 'giveaway' ? COLORS.ok : COLORS.brand)
    .setTitle(`${type.emoji || ''} ${type.label}`.trim())
    .setDescription([
      `Hey ${member} — thanks for opening a ticket.`,
      '',
      type.description,
      '',
      'Please describe your issue in detail. Include screenshots, error messages and your KRYNEX version if relevant. A staff member will reply here.',
      '',
      `Opened ${time(new Date(), 'R')} · Ticket \`${name}\``
    ].join('\n'))
    .setFooter({ text: 'KRYNEX · Tickets' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('krynex:ticket:claim').setLabel('Claim').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('krynex:ticket:close').setLabel('Close ticket').setStyle(ButtonStyle.Danger)
  );
  const ping = support ? `<@&${support.id}>` : (staffIds[0] ? `<@&${staffIds[0]}>` : '');
  await channel.send({
    content: `${member}${ping ? ` · ${ping}` : ''}`,
    embeds: [embed],
    components: [row],
    allowedMentions: { users: [member.id], roles: support ? [support.id] : [] }
  });
  await interaction.editReply({ content: `Your ticket is open: <#${channel.id}>` });
  await logMod(guild, new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle('Ticket opened')
    .setDescription(`${member} (${member.user.tag}) opened <#${channel.id}>`)
    .addFields({ name: 'Type', value: type.label, inline: true })
    .setTimestamp());
}

async function claimTicket(interaction) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  if (!isStaff(member)) {
    await interaction.reply({ content: 'Only KRYNEX staff can claim tickets.', flags: MessageFlags.Ephemeral });
    return;
  }
  const t = tickets()[interaction.channelId];
  if (!t) {
    await interaction.reply({ content: 'This channel is not an open ticket.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (t.claimedBy) {
    await interaction.reply({ content: `Already claimed by <@${t.claimedBy}>.`, flags: MessageFlags.Ephemeral });
    return;
  }
  t.claimedBy = member.id;
  saveStore();
  await interaction.reply({ content: `Ticket claimed by ${member}.`, flags: MessageFlags.Ephemeral });
  await interaction.channel.send({ content: `${member} claimed this ticket and will assist you.`, allowedMentions: { parse: [] } }).catch(() => {});
  await logMod(guild, new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('Ticket claimed')
    .setDescription(`${member} claimed <#${interaction.channelId}>`)
    .setTimestamp());
}

async function buildTranscript(channel) {
  const all = [];
  let before;
  for (let i = 0; i < 50; i++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    for (const m of batch.values()) all.push(m);
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  all.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  const rows = all.map(m => {
    const files = [...m.attachments.values()].map(a => `<div class="att"><a href="${esc(a.url)}">${esc(a.name || 'attachment')}</a></div>`).join('');
    const body = m.cleanContent || m.content || '';
    return `<div class="msg"><div class="meta"><b>${esc(m.author.tag)}</b> <span>${esc(new Date(m.createdTimestamp).toISOString())}</span>${m.author.bot ? ' <em>BOT</em>' : ''}</div><div class="body">${esc(body).replace(/\n/g, '<br>')}</div>${files}</div>`;
  }).join('\n');
  return {
    count: all.length,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>KRYNEX ticket transcript — #${esc(channel.name)}</title><style>body{font:14px/1.55 system-ui,Segoe UI,sans-serif;background:#0b0b12;color:#e8e8f4;max-width:900px;margin:32px auto;padding:0 20px}h1{font-size:22px}.msg{padding:12px 14px;margin:8px 0;border:1px solid #25253a;border-radius:10px;background:#12121d}.meta{font-size:12px;color:#a9a9bd;margin-bottom:4px}.meta b{color:#c4b5fd}.meta em{color:#fbbf24;font-style:normal;font-size:10px}.body{white-space:normal;word-break:break-word}.att a{color:#7aa2ff}</style></head><body><h1>KRYNEX ticket transcript · #${esc(channel.name)}</h1><p>Exported ${esc(new Date().toISOString())} · ${all.length} messages</p>${rows}</body></html>`,
    text: all.map(m => `[${new Date(m.createdTimestamp).toISOString()}] ${m.author.tag}: ${m.cleanContent || m.content || ''}`).join('\n')
  };
}

async function closeTicket(interaction) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const t = tickets()[interaction.channelId];
  if (!t) {
    await interaction.reply({ content: 'This channel is not an open ticket.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (t.closing) {
    await interaction.reply({ content: 'This ticket is already closing…', flags: MessageFlags.Ephemeral });
    return;
  }
  if (member.id !== t.userId && !isStaff(member)) {
    await interaction.reply({ content: 'Only the ticket opener or KRYNEX staff can close this ticket.', flags: MessageFlags.Ephemeral });
    return;
  }
  t.closing = true;
  saveStore();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channel = interaction.channel;
  let tr;
  try {
    tr = await buildTranscript(channel);
  } catch (e) {
    t.closing = false;
    saveStore();
    await interaction.editReply({ content: `Could not read the channel for the transcript: ${errText(e)}` });
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `krynex-transcript-${channel.name}-${stamp}.html`;
  const file = new AttachmentBuilder(Buffer.from(tr.html, 'utf8'), { name: fileName });
  const closeReason = (interaction.options?.getString?.('reason') || '').trim() || 'No reason provided';
  const logEmbed = new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('Ticket closed · transcript')
    .setDescription(`**#${channel.name}** · <@${t.userId}> (${t.userTag || 'user'})`)
    .addFields(
      { name: 'Type', value: ticketType(t.type).label, inline: true },
      { name: 'Opened', value: t.openedAt ? `<t:${Math.floor(new Date(t.openedAt).getTime() / 1000)}:f>` : '—', inline: true },
      { name: 'Closed by', value: `${member} (${member.user.tag})`, inline: true },
      { name: 'Claimed by', value: t.claimedBy ? `<@${t.claimedBy}>` : 'nobody', inline: true },
      { name: 'Messages', value: String(tr.count), inline: true },
      { name: 'Reason', value: closeReason.slice(0, 400), inline: false }
    )
    .setTimestamp();
  const ticketCh = await ticketLogsChannel(guild);
  if (ticketCh) {
    try {
      await ticketCh.send({
        content: `<@${t.userId}> · closed by ${member}`,
        embeds: [logEmbed],
        files: [file],
        allowedMentions: { parse: [] }
      });
    } catch (e) { log.warn('ticket-logs transcript post failed:', errText(e)); }
  } else {
    const modCh = await modLogsChannel(guild);
    if (modCh) {
      try { await modCh.send({ embeds: [logEmbed], files: [file], allowedMentions: { parse: [] } }); }
      catch (e) { log.warn('transcript log failed:', errText(e)); }
    }
  }
  try {
    // Users.fetch works even when the opener already left the guild; fall back to the member object.
    const opener = await interaction.client.users.fetch(t.userId)
      .catch(() => guild.members.fetch(t.userId).catch(() => null));
    if (opener) {
      await opener.send({
        content: `📄 Your **${ticketType(t.type).label}** ticket in **${guild.name}** was closed by ${member.user.tag}.\nReason: ${closeReason}\nHere is your private transcript:`,
        embeds: [logEmbed],
        files: [new AttachmentBuilder(Buffer.from(tr.html, 'utf8'), { name: fileName })],
        allowedMentions: { parse: [] }
      });
    }
  } catch (e) { log.warn('transcript DM failed:', errText(e)); }
  try {
    const dir = dataPath('transcripts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, fileName), tr.html, 'utf8');
    fs.writeFileSync(path.join(dir, fileName.replace(/\.html$/, '.txt')), tr.text, 'utf8');
  } catch (e) { log.warn('transcript disk save failed:', errText(e)); }

  if (!Array.isArray(store.data.closed)) store.data.closed = [];
  store.data.closed.unshift({
    channelId: channel.id, channelName: channel.name, userId: t.userId, type: t.type,
    closedBy: member.id, closedAt: new Date().toISOString(), messages: tr.count
  });
  store.data.closed = store.data.closed.slice(0, 100);
  delete tickets()[channel.id];
  saveStore();

  await interaction.editReply({ content: 'Ticket closed — the transcript was DM\'d to the opener and posted in the ticket logs. This channel will be removed in a few seconds.' });
  await channel.send({ embeds: [new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('Ticket closed')
    .setDescription(`Closed by ${member}. Transcript saved to the staff logs. This channel is removed in a few seconds.`)
    .setFooter({ text: 'KRYNEX · Tickets' })] }).catch(() => {});
  const chId = channel.id;
  setTimeout(() => {
    const ch = guild.channels.cache.get(chId);
    if (ch) ch.delete(`Ticket closed by ${member.user.tag}`).catch(e => log.warn('ticket delete failed:', errText(e)));
  }, 3500);
}

// ── verification ─────────────────────────────────────────────────────────

async function verifyMember(interaction) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const memberRole = roleByName(guild, 'Member');
  const unverified = roleByName(guild, 'Unverified');
  if (!memberRole) {
    await interaction.reply({ content: 'Verification is not configured yet — an admin needs to run `/setup` first.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (member.roles.cache.has(memberRole.id)) {
    await interaction.reply({ content: 'You are already verified — welcome to KRYNEX!', flags: MessageFlags.Ephemeral });
    return;
  }
  if (isLockedDown(guild.id)) {
    await interaction.reply({ content: '🔒 The server is in lockdown right now. Verification is paused until staff lift it — try again shortly.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (member.user.bot) {
    await interaction.reply({ content: 'Bots cannot verify.', flags: MessageFlags.Ephemeral });
    return;
  }
  const cfg = securityConfig();
  const ageMs = Date.now() - (member.user.createdTimestamp || Date.now());
  const trusted = member.id === guild.ownerId || isStaff(member);
  const minAge = Math.max(cfg.verifyMinAgeMs, 15 * 60 * 1000); // at least 15 minutes so throwaway raid accounts cannot Verify; staff/owner bypass
  if (!trusted && ageMs < minAge) {
    const hours = Math.max(1, Math.round(minAge / 3600000));
    await logMod(guild, new EmbedBuilder()
      .setColor(COLORS.warn)
      .setTitle('⚠️ Verification blocked · new account')
      .setDescription(`${member} (${member.user.tag}) pressed Verify with an account younger than **${hours}h**.`)
      .setTimestamp());
    await interaction.reply({ content: `⏳ This account is too new to verify yet (minimum age **${hours}h**). Try again later or open a ticket if you think this is a mistake.`, flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    await member.roles.add(memberRole, 'KRYNEX verification');
    if (unverified && member.roles.cache.has(unverified.id)) {
      await member.roles.remove(unverified, 'KRYNEX verification').catch(() => {});
    }
  } catch (e) {
    log.error('verify role update failed:', e);
    await interaction.reply({ content: `Could not give you the Member role: ${errText(e)}. Please contact an admin.`, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({
    embeds: [new EmbedBuilder()
      .setColor(COLORS.ok)
      .setTitle('You are verified')
      .setDescription(`Welcome to **KRYNEX**, ${member}! You now have access to chat, voice and tickets.\n\nGrab the latest signed build on the website, read the rules and open a ticket if you need help.`)
      .setFooter({ text: 'KRYNEX · Verification' })],
    flags: MessageFlags.Ephemeral
  });
  await logMod(guild, new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('Member verified')
    .setDescription(`${member} (${member.user.tag}) pressed Verify and received **${memberRole.name}**.`)
    .setTimestamp());
  await announceWelcome(guild, member).catch(e => log.warn('welcome failed:', errText(e)));
}

// ── honeypot ─────────────────────────────────────────────────────────────

const honeypotInFlight = new Set();
const HONEYPOT_REASON = 'KRYNEX honeypot: posted in trap channel';

/**
 * Softban = ban (deletes recent messages) followed immediately by unban.
 * The member is removed from the server but can rejoin with a fresh invite;
 * unlike a hard ban it does not stay on the ban list.
 */
export async function softbanMember(guild, member, reason = HONEYPOT_REASON, opts = {}) {
  const attempts = Number.isInteger(opts.attempts) ? Math.max(1, opts.attempts) : 3;
  const retryDelayMs = Number.isFinite(opts.retryDelayMs) ? Math.max(0, opts.retryDelayMs) : 350;
  try {
    await member.ban({ deleteMessageSeconds: 86400, reason });
  } catch (e) {
    return { ok: false, action: `ban failed (${errText(e)})`, banned: false };
  }
  let lastError = '';
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await guild.members.unban(member.id, `${reason} (softban)`);
      return { ok: true, action: 'softbanned', banned: true };
    } catch (e) {
      lastError = errText(e);
      if (attempt + 1 < attempts && retryDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMs * (attempt + 1)));
      }
    }
  }
  return { ok: true, action: `banned (unban failed: ${lastError})`, banned: true, unbanFailed: true };
}

async function onHoneypot(message) {
  const guild = message.guild;
  const member = message.member || await guild.members.fetch(message.author.id).catch(() => null);
  if (!member || member.user.bot) return;
  if (member.id === guild.ownerId || isStaff(member)) return;
  const content = (message.content || '').slice(0, 1000);
  const deleted = await message.delete().then(() => true).catch(() => false);

  const flightKey = `${guild.id}:${member.id}`;
  if (honeypotInFlight.has(flightKey)) return;
  honeypotInFlight.add(flightKey);

  let action = 'timed out for 24h';
  try {
    const res = await softbanMember(guild, member, HONEYPOT_REASON);
    action = res.action;
    if (!res.ok) {
      log.warn(`honeypot softban failed (${res.action}), falling back to timeout`);
      try { await member.timeout(24 * 60 * 60 * 1000, HONEYPOT_REASON); }
      catch (e2) { action = `not removed (${errText(e2)})`; }
    } else if (res.unbanFailed) {
      log.warn(`honeypot softban unban failed for ${member.user.tag} (${member.id}): left banned`);
    }
  } finally {
    honeypotInFlight.delete(flightKey);
  }
  log.warn(`honeypot triggered by ${member.user.tag} (${member.id}) in #${message.channel.name}: ${action}`);
  await logMod(guild, new EmbedBuilder()
    .setColor(COLORS.danger)
    .setTitle('Honeypot triggered')
    .setDescription(`**${member.user.tag}** (<@${member.id}>) posted in <#${message.channelId}> and was **${action}**.`)
    .addFields(
      { name: 'Message deleted', value: deleted ? 'yes' : 'no (missing permissions?)', inline: true },
      { name: 'Content', value: content ? `\`\`\`\n${content.replace(/```/g, "'''")}\n\`\`\`` : '*empty / hidden / attachment only*', inline: false }
    )
    .setTimestamp());
}

// ── slash commands ───────────────────────────────────────────────────────

export const protectorCommands = [
  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('Post a fresh KRYNEX ticket panel in the tickets channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('verify-panel')
    .setDescription('Post a fresh KRYNEX Verify panel in the verify channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('ticket-help')
    .setDescription('Show how the KRYNEX tickets, verification and honeypot work.'),
  new SlashCommandBuilder()
    .setName('close')
    .setDescription('Close this ticket — transcript is DM\'d to the opener and posted in ticket-logs.')
    .addStringOption(o => o.setName('reason').setDescription('Why is this ticket being closed?').setRequired(false).setMaxLength(400))
];

async function handleProtectorCommand(interaction) {
  const member = interaction.guild ? await interaction.guild.members.fetch(interaction.user.id) : null;
  if (interaction.commandName === 'ticket-panel') {
    if (!interaction.inGuild()) return interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral });
    if (!isFounderOrAdmin(member, interaction.guild)) return interaction.reply({ content: 'Only Founder and Admin can post the ticket panel.', flags: MessageFlags.Ephemeral });
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ch = await resolveGuildChannel(interaction.guild, 'tickets', 'tickets') || interaction.channel;
    const msg = await ch.send(buildTicketPanel());
    await interaction.editReply({ content: `Ticket panel posted in <#${ch.id}>: ${msg.url}` });
    return;
  }
  if (interaction.commandName === 'verify-panel') {
    if (!interaction.inGuild()) return interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral });
    if (!isFounderOrAdmin(member, interaction.guild)) return interaction.reply({ content: 'Only Founder and Admin can post the verify panel.', flags: MessageFlags.Ephemeral });
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ch = await resolveGuildChannel(interaction.guild, 'verify', 'verify') || interaction.channel;
    const msg = await ch.send(buildVerifyPanel());
    await interaction.editReply({ content: `Verify panel posted in <#${ch.id}>: ${msg.url}` });
    return;
  }
  if (interaction.commandName === 'close') {
    if (!interaction.inGuild()) return interaction.reply({ content: 'Use this inside a ticket channel.', flags: MessageFlags.Ephemeral });
    await closeTicket(interaction);
    return;
  }
  if (interaction.commandName === 'ticket-help') {
    await interaction.reply({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.brand)
        .setTitle('KRYNEX · Tickets & Verification')
        .setDescription([
          '**Verify** — press the green Verify button. You receive Member and unlock chat + tickets.',
          '**Open a ticket** — press General Support, Bug Reports or Giveaway Won in the tickets channel. You get a private channel with the support team.',
          '**Inside a ticket** — staff can Claim it. The opener or staff can press Close ticket (or use `/close`). A full HTML transcript is DM\'d privately to the ticket opener and posted in `#ticket-logs` before the channel is deleted.',
          '**Honeypot** — never post in the trap channel. Posting there removes you automatically.'
        ].join('\n'))],
      flags: MessageFlags.Ephemeral
    });
  }
}

const PROTECTOR_COMMANDS = new Set(['ticket-panel', 'verify-panel', 'ticket-help', 'close']);
const PROTECTOR_BUTTONS = ['krynex:verify', 'krynex:ticket:claim', 'krynex:ticket:close'];

/**
 * Attach ticket, verification and honeypot listeners to a logged-in client.
 * Safe to call on a client that also handles other commands: unrelated
 * interactions are ignored without replying.
 */
export function attachProtector(client) {
  client.on(Events.InteractionCreate, async interaction => {
    if (interaction.isChatInputCommand()) {
      if (!PROTECTOR_COMMANDS.has(interaction.commandName)) return;
      try {
        await handleProtectorCommand(interaction);
      } catch (e) {
        log.error(`/${interaction.commandName} failed:`, e);
        try {
          const payload = { content: `Something went wrong: ${errText(e)}`, flags: MessageFlags.Ephemeral };
          if (interaction.deferred || interaction.replied) await interaction.editReply({ content: payload.content });
          else await interaction.reply(payload);
        } catch { /* ignore */ }
      }
      return;
    }
    if (!interaction.isButton()) return;
    const id = interaction.customId || '';
    if (!id.startsWith('krynex:')) return;
    if (id !== 'krynex:verify' && !PROTECTOR_BUTTONS.includes(id) && !id.startsWith('krynex:ticket:open:')) return;
    try {
      if (id === 'krynex:verify') await verifyMember(interaction);
      else if (id.startsWith('krynex:ticket:open:')) await openTicket(interaction);
      else if (id === 'krynex:ticket:claim') await claimTicket(interaction);
      else if (id === 'krynex:ticket:close') await closeTicket(interaction);
    } catch (e) {
      log.error('button handler failed:', e);
      try {
        const msg = `Something went wrong: ${errText(e)}`;
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: msg });
        else await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral });
      } catch { /* ignore */ }
    }
  });

  client.on(Events.MessageCreate, message => {
    if (!message.guild || message.author.bot) return;
    const ch = message.channel;
    const hpId = setupChannels().honeypot;
    if (ch.id === hpId || (ch.name && lowerKey(matchKey(ch.name)) === HONEYPOT_NAME)) {
      onHoneypot(message).catch(e => log.warn('honeypot handler failed:', errText(e)));
    }
  });
}

export function protectorStats() {
  return {
    openTickets: Object.keys(store.data.tickets || {}).length,
    closedTickets: (store.data.closed || []).length,
    nextTicket: store.data.counters?.nextTicket || 0
  };
}
