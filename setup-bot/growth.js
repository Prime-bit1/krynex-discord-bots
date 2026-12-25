/**
 * KRYNEX Growth — invite attribution and per-member invite links.
 *
 * Runs on the Setup bot's existing gateway connection (GuildInvites +
 * GuildMembers intents are already on in setup-bot/index.js). Each member can
 * run /invite to get a permanent invite tracked to their account and
 * /invites to see how many real accounts joined through it. No fake members
 * or boosts: attribution only counts actual Discord accounts that joined.
 */
import {
  EmbedBuilder, Events, MessageFlags, SlashCommandBuilder
} from 'discord.js';
import { dataPath, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { isFounderOrAdmin } from '../shared/staff.js';
import { COLORS } from './automation.js';

const log = makeLogger('growth');
const store = new JsonStore(dataPath('growth-store.json'), {
  owners: {}, stats: {}, attributions: []
});
const inviteCache = new Map();

function errText(e) {
  return e && e.message ? e.message : String(e);
}

function owners() {
  if (!store.data.owners || typeof store.data.owners !== 'object') store.data.owners = {};
  return store.data.owners;
}

function stats() {
  if (!store.data.stats || typeof store.data.stats !== 'object') store.data.stats = {};
  return store.data.stats;
}

function attributions() {
  if (!Array.isArray(store.data.attributions)) store.data.attributions = [];
  return store.data.attributions;
}

/**
 * Pick the invite whose use count grew the most between two snapshots.
 * Deterministic tie-break on the invite code so tests and live runs agree.
 */
export function pickInviteByDelta(before = new Map(), after = new Map()) {
  let best = null;
  for (const [code, entry] of after) {
    const uses = Number(typeof entry === 'object' && entry !== null ? entry.uses : entry) || 0;
    const prevEntry = before.get(code);
    const prev = Number(typeof prevEntry === 'object' && prevEntry !== null ? prevEntry.uses : prevEntry) || 0;
    const delta = uses - prev;
    if (delta <= 0) continue;
    if (!best || delta > best.delta || (delta === best.delta && code < best.code)) {
      best = { code, delta, inviterId: entry?.inviterId || entry?.inviter?.id || null };
    }
  }
  return best;
}

export function inviteShareMessage(inviteUrl, inviterName) {
  return [
    `**KRYNEX** — fast Roblox Lua executor with live Luau workspace, script hub and signed auto-updates.`,
    `Join here: ${inviteUrl}`,
    '',
    `-# Shared by ${inviterName}`
  ].join('\n');
}

function snapshot(invites) {
  const out = new Map();
  for (const [, inv] of invites) {
    out.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || inv.inviterId || null });
  }
  return out;
}

async function primeGuild(guild) {
  if (!guild) return;
  try {
    const invites = await guild.invites.fetch();
    inviteCache.set(guild.id, snapshot(invites));
  } catch (e) {
    log.warn(`could not read invites for guild ${guild.id}: ${errText(e)}`);
  }
}

function logChannel(guild) {
  const saved = loadSetupResult();
  if (!saved || saved.guildId !== guild.id) return null;
  for (const key of ['modLogs', 'ticketLogs', 'staffChat']) {
    const id = saved.channels?.[key];
    if (!id) continue;
    const ch = guild.channels.cache.get(id);
    if (ch && ch.isTextBased?.()) return ch;
  }
  return null;
}

function ownerFor(guildId, code, fallbackInviterId) {
  return owners()[`${guildId}:${code}`] || fallbackInviterId || null;
}

async function attributeJoin(client, member) {
  const guild = member.guild;
  if (!guild || member.user?.bot) return;
  let invites;
  try {
    invites = await guild.invites.fetch();
  } catch (e) {
    log.warn(`invite attribution fetch failed for ${guild.id}: ${errText(e)}`);
    return;
  }
  const after = snapshot(invites);
  const before = inviteCache.get(guild.id) || new Map();
  const hit = pickInviteByDelta(before, after);
  inviteCache.set(guild.id, after);
  if (!hit) return;

  const inviterId = ownerFor(guild.id, hit.code, hit.inviterId);
  if (!inviterId || inviterId === member.id) return;

  const key = `${guild.id}:${inviterId}`;
  const entry = stats()[key] || { joins: 0 };
  entry.joins = (Number(entry.joins) || 0) + 1;
  entry.lastJoinAt = new Date().toISOString();
  stats()[key] = entry;
  attributions().unshift({
    guildId: guild.id, memberId: member.id, inviterId, code: hit.code, at: new Date().toISOString()
  });
  if (attributions().length > 200) attributions().length = 200;
  store.flush();

  let inviterTag = `<@${inviterId}>`;
  const inviter = guild.members.cache.get(inviterId) || await guild.members.fetch(inviterId).catch(() => null);
  if (inviter) inviterTag = `${inviter.user.tag}`;

  log.info(`invite ${hit.code}: ${inviterTag} (${inviterId}) invited ${member.user.tag} (${member.id})`);
  const ch = logChannel(guild);
  if (ch) {
    const embed = new EmbedBuilder()
      .setColor(COLORS.ok)
      .setTitle('New invite join')
      .setDescription(`**${member.user.tag}** (<@${member.id}>) joined through **${inviterTag}**'s invite \`${hit.code}\`.`)
      .addFields({ name: 'Total real joins', value: String(entry.joins), inline: true })
      .setFooter({ text: 'KRYNEX · Invites' });
    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
  }
  if (inviter && inviter.id !== guild.ownerId) {
    await inviter.send({
      embeds: [new EmbedBuilder()
        .setColor(COLORS.ok)
        .setTitle('🎉 Someone joined with your invite')
        .setDescription(`**${member.user.tag}** just joined **${guild.name}** through your invite \`${hit.code}\`.`)
        .addFields({ name: 'Your total', value: `${entry.joins} real join${entry.joins === 1 ? '' : 's'}`, inline: true })
        .setFooter({ text: 'KRYNEX · Invites' })]
    }).catch(() => {});
  }
}

async function ensurePersonalInvite(guild, member, channel) {
  const map = owners();
  const existing = Object.entries(map).find(([key, uid]) => uid === member.id && key.startsWith(`${guild.id}:`));
  if (existing) {
    const code = existing[0].slice(`${guild.id}:`.length);
    const live = await guild.invites.fetch(code).catch(() => null);
    if (live) return live;
  }
  const target = channel && channel.isTextBased?.() ? channel : null;
  if (!target) return null;
  const invite = await target.createInvite({
    maxAge: 0,
    maxUses: 0,
    unique: true,
    reason: `KRYNEX personal invite for ${member.user.tag} (${member.id})`
  });
  map[`${guild.id}:${invite.code}`] = member.id;
  store.flush();
  return invite;
}

export const growthCommands = [
  new SlashCommandBuilder()
    .setName('invite')
    .setDescription('Get your personal KRYNEX invite link and share text (joins are tracked to you).'),
  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('Show how many real members joined through a member\'s invites.')
    .addUserOption(o => o.setName('member').setDescription('Member to check (default: yourself)'))
];

async function handleInvite(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    await interaction.editReply({ content: 'Could not resolve your server membership.' });
    return;
  }
  let invite;
  try {
    invite = await ensurePersonalInvite(guild, member, interaction.channel);
  } catch (e) {
    await interaction.editReply({ content: `Could not create an invite: ${errText(e)}` });
    return;
  }
  if (!invite) {
    await interaction.editReply({ content: 'Could not create an invite in this channel.' });
    return;
  }
  const key = `${guild.id}:${member.id}`;
  const joins = Number(stats()[key]?.joins) || 0;
  const url = `https://discord.gg/${invite.code}`;
  const embed = new EmbedBuilder()
    .setColor(COLORS.brand)
    .setTitle('📣 Your KRYNEX invite')
    .setDescription([
      `Your personal link: **${url}**`,
      '',
      'Copy this share text:',
      '```',
      inviteShareMessage(url, member.user.tag),
      '```'
    ].join('\n'))
    .addFields({ name: 'Real joins tracked', value: String(joins), inline: true })
    .setFooter({ text: 'KRYNEX · Invites' });
  await interaction.editReply({ embeds: [embed] });
  const saved = loadSetupResult();
  if (saved?.guildId === guild.id) {
    const logCh = logChannel(guild);
    if (logCh) {
      await logCh.send({
        embeds: [new EmbedBuilder()
          .setColor(COLORS.info)
          .setTitle('Personal invite created')
          .setDescription(`**${member.user.tag}** (<@${member.id}>) created invite \`${invite.code}\`.`)
          .setFooter({ text: 'KRYNEX · Invites' })],
        allowedMentions: { parse: [] }
      }).catch(() => {});
    }
  }
}

export async function handleInvites(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral });
    return;
  }
  const target = interaction.options.getUser('member') || interaction.user;
  const key = `${guild.id}:${target.id}`;
  const entry = stats()[key] || { joins: 0 };
  const rows = Object.entries(stats())
    .filter(([k]) => k.startsWith(`${guild.id}:`))
    .map(([k, v]) => ({ userId: k.slice(guild.id.length + 1), joins: Number(v.joins) || 0 }))
    .filter(r => r.joins > 0)
    .sort((a, b) => b.joins - a.joins || a.userId.localeCompare(b.userId));
  const rank = rows.findIndex(r => r.userId === target.id) + 1;
  const top = rows.slice(0, 5).map((r, i) => `**${i + 1}.** <@${r.userId}> — ${r.joins} join${r.joins === 1 ? '' : 's'}`).join('\n') || 'No tracked joins yet.';
  const saved = loadSetupResult();
  const verify = saved?.guildId === guild.id ? saved.channels?.verify : null;
  const embed = new EmbedBuilder()
    .setColor(COLORS.brand)
    .setTitle(`📊 Invites · ${target.username}`)
    .setDescription([
      `<@${target.id}> has **${Number(entry.joins) || 0}** tracked real join${(Number(entry.joins) || 0) === 1 ? '' : 's'}${rank ? ` · rank #${rank}` : ''}.`,
      '',
      'Use `/invite` to get your personal link.',
      verify ? `New here? Start at <#${verify}>.` : ''
    ].filter(Boolean).join('\n'))
    .addFields({ name: '🏆 Top inviters', value: top })
    .setFooter({ text: 'KRYNEX · Invites · real accounts only' });
  await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

export function attachGrowth(client) {
  if (!client || typeof client.on !== 'function') return;
  client.on(Events.ClientReady, () => {
    for (const guild of client.guilds.cache.values()) primeGuild(guild).catch(() => {});
  });
  client.on(Events.GuildCreate, guild => { primeGuild(guild).catch(() => {}); });
  client.on(Events.InviteCreate, invite => {
    if (!invite.guild) return;
    const cache = inviteCache.get(invite.guild.id) || new Map();
    cache.set(invite.code, { uses: invite.uses || 0, inviterId: invite.inviter?.id || null });
    inviteCache.set(invite.guild.id, cache);
  });
  client.on(Events.InviteDelete, invite => {
    if (!invite.guild) return;
    const cache = inviteCache.get(invite.guild.id);
    if (cache) cache.delete(invite.code);
  });
  client.on(Events.GuildMemberAdd, member => {
    attributeJoin(client, member).catch(e => log.warn('invite attribution failed:', errText(e)));
  });
  client.on(Events.InteractionCreate, async interaction => {
    try {
      if (interaction.isChatInputCommand() && interaction.commandName === 'invite') {
        await handleInvite(interaction);
        return;
      }
      if (interaction.isChatInputCommand() && interaction.commandName === 'invites') {
        await handleInvites(interaction);
      }
    } catch (e) {
      log.error('growth interaction failed:', e);
      try {
        const payload = { content: `Something went wrong: ${errText(e)}`, flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: payload.content });
        else await interaction.reply(payload);
      } catch { /* ignore */ }
    }
  });
}

export function growthStats() {
  return {
    trackedInviters: Object.keys(stats()).length,
    totalTrackedJoins: Object.values(stats()).reduce((n, v) => n + (Number(v.joins) || 0), 0),
    attributions: attributions().length
  };
}
