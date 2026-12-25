/**
 * KRYNEX Community — built-in giveaway system for the main bot.
 *
 * Runs on the Setup bot's existing gateway connection (only non-privileged
 * Guilds + GuildMessages intents). Giveaways survive restarts through
 * data/giveaway-store.json and end automatically on time.
 */
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  Events, MessageFlags, PermissionFlagsBits, SlashCommandBuilder
} from 'discord.js';
import { dataPath, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { findRole, isFounderOrAdmin } from '../shared/staff.js';
import { PING_ROLE_BUTTONS } from './automation.js';

const log = makeLogger('giveaways');
const store = new JsonStore(dataPath('giveaway-store.json'), { nextId: 1, giveaways: {} });
const processing = new Set();
export const GIVEAWAY_COLOR = 0x8b5cf6;
export const GIVEAWAY_ID_PREFIX = 'krynex:giveaway:join:';

function giveaways() {
  if (!store.data.giveaways || typeof store.data.giveaways !== 'object') store.data.giveaways = {};
  return store.data.giveaways;
}

function save() {
  store.flush();
}

function errText(e) {
  return e && e.message ? e.message : String(e);
}

export function parseDuration(text) {
  const m = /^(\d+)\s*(s|m|h|d)$/i.exec(String(text || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
  const ms = n * mult * 1000;
  if (!Number.isFinite(ms) || ms < 5000 || ms > 30 * 86400 * 1000) return null;
  return ms;
}

export function fmtDuration(ms) {
  const s = Math.round(Number(ms) / 1000);
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

export function giveawayCommand() {
  return new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('🎉 Start, end, reroll or list KRYNEX giveaways.')
    .addSubcommand(sc => sc
      .setName('start')
      .setDescription('🎁 Start a new giveaway with an entry button.')
      .addStringOption(o => o.setName('prize').setDescription('What are you giving away?').setRequired(true).setMaxLength(200))
      .addStringOption(o => o.setName('duration').setDescription('How long? e.g. 10m, 2h, 1d (5s – 30d)').setRequired(true))
      .addIntegerOption(o => o.setName('winners').setDescription('How many winners? (default 1)').setMinValue(1).setMaxValue(20).setRequired(false))
      .addStringOption(o => o.setName('description').setDescription('Optional extra details for the giveaway').setRequired(false).setMaxLength(1000))
      .addBooleanOption(o => o.setName('ping').setDescription('Ping the Member role? (default true)').setRequired(false))
      .addChannelOption(o => o.setName('channel').setDescription('Channel to post in (default: current channel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement).setRequired(false)))
    .addSubcommand(sc => sc
      .setName('end')
      .setDescription('🏁 End an active giveaway immediately.')
      .addIntegerOption(o => o.setName('giveaway_id').setDescription('Giveaway number (see /giveaway list)').setRequired(true).setMinValue(1)))
    .addSubcommand(sc => sc
      .setName('reroll')
      .setDescription('🔄 Pick new winners for an ended giveaway.')
      .addIntegerOption(o => o.setName('giveaway_id').setDescription('Giveaway number (see /giveaway list)').setRequired(true).setMinValue(1))
      .addIntegerOption(o => o.setName('winners').setDescription('Optional new winner count').setRequired(false).setMinValue(1).setMaxValue(20)))
    .addSubcommand(sc => sc
      .setName('list')
      .setDescription('📋 Show active and recent giveaways.'))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
}

export function buildGiveawayEmbed(g, now = Date.now()) {
  const ends = Math.floor(Number(g.endsAt) / 1000);
  const created = Math.floor(Number(g.createdAt || now) / 1000);
  const ended = !!g.ended;
  const winnerLine = g.winnerIds && g.winnerIds.length
    ? g.winnerIds.map(id => `<@${id}>`).join(', ')
    : '*No valid entries*';
  const lines = [
    g.description ? g.description : null,
    g.description ? '' : null,
    ended
      ? '🔒 **Entries are closed.** Thanks to everyone who joined!'
      : `🎁 **Prize:** ${g.prize}\n\nPress **🎉 Enter Giveaway** below for your chance to win!`,
    '',
    ended ? `⏰ **Ended:** <t:${ends}:f>` : `⏰ **Ends:** <t:${ends}:R> · <t:${ends}:f>`,
    `🏆 **Winners:** ${g.winnersCount}`,
    ended ? `🥇 **Winner${g.winnerIds?.length === 1 ? '' : 's'}:** ${winnerLine}` : null
  ].filter(x => x !== null);
  const embed = new EmbedBuilder()
    .setColor(ended ? 0x64748b : GIVEAWAY_COLOR)
    .setTitle(ended ? `🎉 GIVEAWAY ENDED · ${g.prize}` : `🎉 GIVEAWAY · ${g.prize}`)
    .setDescription(lines.join('\n'))
    .addFields(
      { name: '🎟️ Entries', value: String(g.entries?.length || 0), inline: true },
      { name: '👑 Hosted by', value: `<@${g.hostId}>`, inline: true }
    )
    .setFooter({ text: `KRYNEX · Giveaway #${g.id}${ended && g.rerolledAt ? ' · rerolled' : ''}` })
    .setTimestamp(ended ? new Date(g.endedAt || now) : new Date(g.createdAt || now));
  return embed;
}

export function buildGiveawayRow(g) {
  if (g.ended) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`krynex:giveaway:ended:${g.id}`)
        .setLabel('🔒 Giveaway ended')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true)
    );
  }
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${GIVEAWAY_ID_PREFIX}${g.id}`)
      .setLabel('🎉 Enter Giveaway')
      .setStyle(ButtonStyle.Primary)
  );
}

export function buildGiveawayPayload(g) {
  return { embeds: [buildGiveawayEmbed(g)], components: [buildGiveawayRow(g)] };
}

function pickWinners(entries, count, exclude = []) {
  const excluded = new Set(exclude.map(String));
  const pool = [...new Set((entries || []).map(String))].filter(id => !excluded.has(id));
  const out = [];
  while (out.length < count && pool.length) {
    const i = Math.floor(Math.random() * pool.length);
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

async function fetchGuild(client, guildId) {
  return client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
}

async function fetchChannel(client, guild, channelId) {
  return guild?.channels.cache.get(channelId)
    || client.channels.cache.get(channelId)
    || await client.channels.fetch(channelId).catch(() => null);
}

async function finishGiveaway(client, g, { reroll = false, newCount = null, by = null } = {}) {
  const key = `${g.id}:${reroll ? 'reroll' : 'end'}`;
  if (processing.has(key)) return { ok: false, message: 'Already processing this giveaway.' };
  processing.add(key);
  try {
    const guild = await fetchGuild(client, g.guildId);
    const channel = await fetchChannel(client, guild, g.channelId);
    const message = channel && g.messageId
      ? await channel.messages.fetch(g.messageId).catch(() => null)
      : null;

    if (reroll) {
      if (!g.ended) return { ok: false, message: 'That giveaway is still running — end it first.' };
      const count = Math.max(1, Math.min(20, Number(newCount) || g.winnersCount || 1));
      const winners = pickWinners(g.entries, count, g.winnerIds || []);
      if (!winners.length) return { ok: false, message: 'No other eligible entries are left to reroll.' };
      g.winnerIds = winners;
      g.winnersCount = count;
      g.rerolledAt = new Date().toISOString();
      g.rerolledBy = by || 'timer';
      save();
      if (message) {
        await message.edit({ ...buildGiveawayPayload(g), allowedMentions: { parse: [] } }).catch(e => log.warn(`reroll message edit failed for #${g.id}: ${errText(e)}`));
      }
      if (channel) {
        await channel.send({
          content: `🔄 **Giveaway #${g.id} rerolled!** New winner${winners.length === 1 ? '' : 's'}: ${winners.map(id => `<@${id}>`).join(', ')} — congrats on **${g.prize}**! 🎉`,
          allowedMentions: { users: winners, parse: [] }
        }).catch(e => log.warn(`reroll announcement failed for #${g.id}: ${errText(e)}`));
      }
      log.info(`giveaway #${g.id} rerolled: ${winners.join(', ')}`);
      return { ok: true, winners };
    }

    if (g.ended) return { ok: false, message: 'That giveaway already ended.' };
    g.ended = true;
    g.endedAt = Date.now();
    g.endedBy = by || 'timer';
    g.winnerIds = pickWinners(g.entries, Math.max(1, g.winnersCount || 1));
    save();
    if (message) {
      await message.edit({ ...buildGiveawayPayload(g), allowedMentions: { parse: [] } }).catch(e => log.warn(`ended message edit failed for #${g.id}: ${errText(e)}`));
    }
    if (channel) {
      const wins = g.winnerIds.length
        ? `🥳 Congratulations ${g.winnerIds.map(id => `<@${id}>`).join(', ')} — you won **${g.prize}**! 🎉`
        : '😢 Nobody entered this giveaway, so there is no winner.';
      await channel.send({
        content: wins,
        allowedMentions: g.winnerIds.length ? { users: g.winnerIds, parse: [] } : { parse: [] }
      }).catch(e => log.warn(`giveaway announcement failed for #${g.id}: ${errText(e)}`));
    }
    log.info(`giveaway #${g.id} ended: winners=${g.winnerIds.join(', ') || 'none'}`);
    return { ok: true, winners: g.winnerIds };
  } finally {
    processing.delete(key);
  }
}

async function handleGiveawayCommand(interaction) {
  const sub = interaction.options.getSubcommand();
  const guild = interaction.guild;
  const member = interaction.member;
  const canManage = !!guild && isFounderOrAdmin(member, guild);
  if (!guild || !canManage) {
    await interaction.reply({ content: '🎩 Only Founder and Admin can manage giveaways.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (sub === 'start') {
    const prize = interaction.options.getString('prize', true).trim();
    const durationText = interaction.options.getString('duration', true);
    const durationMs = parseDuration(durationText);
    if (!durationMs) {
      await interaction.reply({ content: '⚠️ Invalid duration. Use e.g. `10m`, `2h` or `1d` (between 5s and 30d).', flags: MessageFlags.Ephemeral });
      return;
    }
    const winnersCount = interaction.options.getInteger('winners') || 1;
    const description = interaction.options.getString('description') || '';
    const ping = interaction.options.getBoolean('ping') !== false;
    const chosen = interaction.options.getChannel('channel') || interaction.channel;
    if (!chosen || typeof chosen.send !== 'function') {
      await interaction.reply({ content: '⚠️ I cannot post in that channel. Pick a normal text channel.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const id = Number(store.data.nextId) || 1;
    store.data.nextId = id + 1;
    const now = Date.now();
    const g = {
      id,
      guildId: guild.id,
      channelId: chosen.id,
      messageId: null,
      hostId: interaction.user.id,
      prize,
      description,
      winnersCount,
      endsAt: now + durationMs,
      createdAt: now,
      entries: [],
      ended: false,
      winnerIds: []
    };
    const setup = loadSetupResult();
    const memberRoleId = setup?.roles?.Member || '';
    const pingRole = ping && memberRoleId ? memberRoleId : '';
    g.messageId = null;
    giveaways()[String(id)] = g;
    try {
      const sent = await chosen.send({
        ...buildGiveawayPayload(g),
        content: pingRole ? `📣 <@&${pingRole}> — a new giveaway just started!` : undefined,
        allowedMentions: pingRole ? { roles: [pingRole] } : { parse: [] }
      });
      g.messageId = sent.id;
      save();
    } catch (e) {
      delete giveaways()[String(id)];
      store.data.nextId = id;
      save();
      await interaction.editReply({ content: `❌ Could not post the giveaway in <#${chosen.id}>: ${errText(e)}` });
      return;
    }
    log.info(`giveaway #${id} started by ${interaction.user.tag}: ${prize} (${fmtDuration(durationMs)}, ${winnersCount} winner(s)) in #${chosen.id}`);
    await interaction.editReply({ content: `🎉 Giveaway **#${id}** started in <#${chosen.id}> — ends <t:${Math.floor(g.endsAt / 1000)}:R>!` });
    return;
  }

  if (sub === 'end') {
    const id = interaction.options.getInteger('giveaway_id', true);
    const g = giveaways()[String(id)];
    if (!g) {
      await interaction.reply({ content: `⚠️ Giveaway #${id} was not found.`, flags: MessageFlags.Ephemeral });
      return;
    }
    if (g.ended) {
      await interaction.reply({ content: `⚠️ Giveaway #${id} already ended — use \`/giveaway reroll\` if you need new winners.`, flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await finishGiveaway(interaction.client, g, { by: interaction.user.id });
    if (!res.ok) {
      await interaction.editReply({ content: `⚠️ ${res.message}` });
      return;
    }
    await interaction.editReply({ content: res.winners.length ? `🏁 Giveaway #${id} ended — winner${res.winners.length === 1 ? '' : 's'}: ${res.winners.map(u => `<@${u}>`).join(', ')}` : `🏁 Giveaway #${id} ended without any entries.` });
    return;
  }

  if (sub === 'reroll') {
    const id = interaction.options.getInteger('giveaway_id', true);
    const count = interaction.options.getInteger('winners');
    const g = giveaways()[String(id)];
    if (!g) {
      await interaction.reply({ content: `⚠️ Giveaway #${id} was not found.`, flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await finishGiveaway(interaction.client, g, { reroll: true, newCount: count, by: interaction.user.id });
    if (!res.ok) {
      await interaction.editReply({ content: `⚠️ ${res.message}` });
      return;
    }
    await interaction.editReply({ content: `🔄 Giveaway #${id} rerolled — new winner${res.winners.length === 1 ? '' : 's'}: ${res.winners.map(u => `<@${u}>`).join(', ')}` });
    return;
  }

  if (sub === 'list') {
    const all = Object.values(giveaways()).sort((a, b) => b.createdAt - a.createdAt);
    if (!all.length) {
      await interaction.reply({ content: '📋 No giveaways have been hosted yet. Start one with `/giveaway start`!', flags: MessageFlags.Ephemeral });
      return;
    }
    const lines = all.slice(0, 10).map(g => {
      const status = g.ended ? `ended · winners: ${g.winnerIds?.length ? g.winnerIds.map(u => `<@${u}>`).join(', ') : 'none'}` : `active · ends <t:${Math.floor(g.endsAt / 1000)}:R>`;
      return `**#${g.id}** 🎁 ${g.prize} — ${g.entries?.length || 0} entries — ${status}`;
    });
    const embed = new EmbedBuilder()
      .setColor(GIVEAWAY_COLOR)
      .setTitle('🎉 KRYNEX Giveaways')
      .setDescription(lines.join('\n'))
      .setFooter({ text: 'KRYNEX · Giveaways' });
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }
}

async function handleGiveawayButton(interaction) {
  const id = String(interaction.customId.slice(GIVEAWAY_ID_PREFIX.length));
  const g = giveaways()[id];
  if (!g || g.ended) {
    await interaction.reply({ content: g ? '🔒 This giveaway has already ended.' : '⚠️ This giveaway no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (interaction.user.bot) return;
  const setup = loadSetupResult();
  const roles = interaction.member?.roles;
  const roleCache = roles?.cache;
  const memberRoleId = setup?.guildId === g.guildId ? setup?.roles?.Member : null;
  const unverifiedId = setup?.guildId === g.guildId ? setup?.roles?.Unverified : null;
  if (roleCache && memberRoleId && !roleCache.has(memberRoleId)) {
    const why = unverifiedId && roleCache.has(unverifiedId)
      ? `⏳ Verify first — press the button in <#${setup?.channels?.verify || 'the verify channel'}> to unlock giveaways.`
      : '🛡️ Only verified **Member**s can enter this giveaway.';
    await interaction.reply({ content: why, flags: MessageFlags.Ephemeral });
    return;
  }
  const entries = Array.isArray(g.entries) ? g.entries : (g.entries = []);
  const uid = interaction.user.id;
  const idx = entries.indexOf(uid);
  let message;
  if (idx >= 0) {
    entries.splice(idx, 1);
    message = `👋 You left giveaway **#${g.id}** for **${g.prize}**. You can rejoin any time before it ends.`;
  } else {
    entries.push(uid);
    message = `🎉 You are in! Good luck winning **${g.prize}** in giveaway **#${g.id}**.`;
  }
  save();
  await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
  try {
    if (interaction.message) {
      await interaction.message.edit({ ...buildGiveawayPayload(g), allowedMentions: { parse: [] } });
    }
  } catch (e) {
    log.warn(`giveaway #${id} embed update failed: ${errText(e)}`);
  }
}

let timer = null;
async function tick(client) {
  if (!client.isReady()) return;
  const now = Date.now();
  for (const g of Object.values(giveaways())) {
    if (g && !g.ended && Number(g.endsAt) <= now) {
      try {
        await finishGiveaway(client, g, { by: 'timer' });
      } catch (e) {
        log.warn(`giveaway #${g.id} auto-end failed: ${errText(e)}`);
      }
    }
  }
}

/**
 * Attach giveaway command, buttons and the auto-end timer to the bot client.
 * Unrelated commands/buttons are ignored.
 */
async function handlePingRole(interaction) {
  const button = PING_ROLE_BUTTONS.find(b => b.id.toLowerCase() === String(interaction.customId || '').toLowerCase());
  if (!button) return;
  const guild = interaction.guild;
  if (!guild) return;
  const role = findRole(guild, button.role);
  if (!role) {
    await interaction.reply({ content: `The ${button.role} ping role is missing — run /setup to restore it.`, flags: MessageFlags.Ephemeral });
    return;
  }
  const member = await guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    await interaction.reply({ content: 'Could not find your server membership.', flags: MessageFlags.Ephemeral });
    return;
  }
  const has = member.roles.cache.has(role.id);
  try {
    if (has) await member.roles.remove(role, 'KRYNEX ping role toggle');
    else await member.roles.add(role, 'KRYNEX ping role toggle');
  } catch (e) {
    await interaction.reply({ content: `Could not update your ping role: ${errText(e)}`, flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({
    content: has ? `🔕 Removed ${role} — you will no longer be pinged for ${button.label}.` : `🔔 Added ${role} — you will be pinged for ${button.label}.`,
    flags: MessageFlags.Ephemeral
  });
}

export function attachCommunity(client) {
  client.on(Events.InteractionCreate, async interaction => {
    try {
      if (interaction.isChatInputCommand() && interaction.commandName === 'giveaway') {
        await handleGiveawayCommand(interaction);
        return;
      }
      if (interaction.isButton() && String(interaction.customId || '').startsWith(GIVEAWAY_ID_PREFIX)) {
        await handleGiveawayButton(interaction);
      }
      if (interaction.isButton() && String(interaction.customId || '').startsWith('krynex:ping:')) {
        await handlePingRole(interaction);
      }
    } catch (e) {
      log.error('giveaway interaction failed:', e);
      try {
        const payload = { content: `Something went wrong: ${errText(e)}`, flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: payload.content });
        else await interaction.reply(payload);
      } catch { /* ignore */ }
    }
  });
  if (!timer) {
    timer = setInterval(() => { tick(client).catch(e => log.warn('giveaway timer failed:', errText(e))); }, 15000);
    if (typeof timer.unref === 'function') timer.unref();
    setTimeout(() => { tick(client).catch(() => {}); }, 4000).unref?.();
  }
}

export function giveawayStats() {
  const all = Object.values(giveaways());
  return { active: all.filter(g => !g.ended).length, ended: all.filter(g => g.ended).length };
}
