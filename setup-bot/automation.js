/**
 * Server automation that goes beyond roles and channels:
 *  - AutoMod protection rules (slurs / sexual content / profanity presets,
 *    spam, mention spam, scam keywords) with alerts routed to #mod-logs
 *  - ready-made panels for #verify, #tickets, #rules, #welcome and
 *    #announcements, upserted so re-running /setup never spams duplicates
 */
import {
  ActionRowBuilder, AutoModerationActionType as A, AutoModerationRuleEventType as E,
  AutoModerationRuleTriggerType as T, ButtonBuilder, ButtonStyle, EmbedBuilder,
  GuildExplicitContentFilter, GuildVerificationLevel
} from 'discord.js';
import { env } from '../shared/env.js';
import { HONEYPOT_NAME, RULES, TICKET_TYPES } from './plan.js';
import { loadSetupResult } from '../shared/setupResult.js';

export const COLORS = {
  brand: 0x8b5cf6,
  ok: 0x34d399,
  warn: 0xfbbf24,
  danger: 0xf87171,
  info: 0x38bdf8
};

function errText(e) {
  return e && e.message ? e.message : String(e);
}

function siteUrl() {
  const u = env('KRYNEX_SITE_URL', 'https://prime-bit1.github.io/krynex/');
  return u.endsWith('/') ? u : u + '/';
}

// ── AutoMod ──────────────────────────────────────────────────────────────

export async function applyProtection(guild, plan, result) {
  const out = { created: [], updated: [], skipped: [], errors: [] };
  const modLogs = guild.channels.cache.get(result.channelIds.modLogs)
    || await guild.channels.fetch(result.channelIds.modLogs).catch(() => null);
  const staffIds = ['Founder', 'Admin', 'Moderator', 'Support', 'Bots']
    .map(name => result.roleIds?.[name]).filter(Boolean);
  const alert = modLogs ? [{ type: A.SendAlertMessage, metadata: { channel: modLogs } }] : [];
  const block = text => ({ type: A.BlockMessage, metadata: { customMessage: text } });
  const timeout = seconds => ({ type: A.Timeout, metadata: { durationSeconds: seconds } });
  const rules = [
    {
      name: '🚫 | Slurs & explicit content',
      legacyName: 'KRYNEX · Slurs & explicit content',
      triggerType: T.KeywordPreset,
      triggerMetadata: { presets: plan.protection.presets },
      // Discord does not allow timeout actions on preset rules.
      actions: [
        block('That language is not allowed here. Please rephrase and follow the server rules.'),
        ...alert
      ]
    },
    {
      name: '🎣 | Scam keywords',
      legacyName: 'KRYNEX · Scam keywords',
      triggerType: T.Keyword,
      triggerMetadata: { keywordFilter: plan.protection.bannedWords },
      actions: [
        block('This message looks like a scam or advertisement. KRYNEX never asks for your password or tokens.'),
        timeout(1800),
        ...alert
      ]
    },
    {
      name: '📣 | Mention spam',
      legacyName: 'KRYNEX · Mention spam',
      triggerType: T.MentionSpam,
      triggerMetadata: { mentionTotalLimit: plan.protection.mentionLimit, mentionRaidProtectionEnabled: false },
      actions: [
        block('Too many mentions in one message. Please mention fewer people.'),
        timeout(600),
        ...alert
      ]
    },
    {
      name: '🌀 | Spam',
      legacyName: 'KRYNEX · Spam',
      triggerType: T.Spam,
      triggerMetadata: {},
      // Spam-triggered rules only support blocking the message + alerts.
      actions: [
        block('Slow down — spam and flooding are not allowed.'),
        ...alert
      ]
    }
  ];

  let existingRules;
  try {
    existingRules = await guild.autoModerationRules.fetch();
  } catch (e) {
    out.errors.push(`automod fetch: ${errText(e)}`);
    return out;
  }

  for (const def of rules) {
    const payload = {
      name: def.name,
      eventType: E.MessageSend,
      triggerType: def.triggerType,
      triggerMetadata: def.triggerMetadata,
      actions: def.actions,
      enabled: true,
      exemptRoles: staffIds,
      exemptChannels: []
    };
    const existing = existingRules.find(r => r.name === def.name || r.name === def.legacyName);
    try {
      if (existing) {
        await existing.edit(payload);
        out.updated.push(def.name);
      } else {
        await guild.autoModerationRules.create(payload);
        out.created.push(def.name);
      }
    } catch (e) {
      out.errors.push(`${def.name}: ${errText(e)}`);
    }
  }
  return out;
}

// ── Server hardening ────────────────────────────────────────────────────

/**
 * Harden built-in raid gates: High join verification and explicit-content
 * filtering for all members. mfa_level is not editable through the API, so
 * the owner must also enable "Require 2FA for moderation" in Server Settings.
 */
export async function hardenGuild(guild) {
  const out = { changed: [], notes: [], errors: [] };
  try {
    const patch = {};
    const level = Number(guild.verificationLevel ?? 0);
    const filter = Number(guild.explicitContentFilter ?? 0);
    if (level < GuildVerificationLevel.High) patch.verificationLevel = GuildVerificationLevel.High;
    if (filter < GuildExplicitContentFilter.AllMembers) patch.explicitContentFilter = GuildExplicitContentFilter.AllMembers;
    if (Object.keys(patch).length) {
      await guild.edit(patch, 'KRYNEX Security: hardened join & content filters');
      out.changed = Object.keys(patch);
    }
    if (Number(guild.mfaLevel ?? 0) < 1) out.notes.push('mfa_level: enable "Require 2FA for moderation" in Server Settings → Moderation (owner only; not settable by bots)');
  } catch (e) {
    out.errors.push(errText(e));
  }
  return out;
}

// ── Panels ───────────────────────────────────────────────────────────────

function baseEmbed(color = COLORS.brand) {
  return new EmbedBuilder().setColor(color);
}

function channelRef(channels, key, fallback) {
  return channels && channels[key] ? `<#${channels[key]}>` : fallback;
}

export function buildVerifyPanel(channels = {}) {
  const embed = baseEmbed()
    .setTitle('✅ Verify · unlock KRYNEX')
    .setDescription([
      'Welcome! Press **Verify** below to confirm you are human. 🎉',
      '',
      'You will instantly receive the **Member** role and unlock chat, ticket support, voice and all community channels.',
      '',
      '-# One click · no captcha · leaving the Unverified role behind.'
    ].join('\n'))
    .addFields(
      { name: '✨ After verifying', value: `Chat in ${channelRef(channels, 'general', '`#general`')} · open tickets in ${channelRef(channels, 'tickets', '`#tickets`')} · join voice · download KRYNEX`, inline: false },
      { name: '🛡️ Protected server', value: 'AutoMod · anti-raid & anti-nuke · anti-spam · honeypot · ticket transcripts', inline: false }
    )
    .setFooter({ text: 'KRYNEX · Verification' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('krynex:verify').setLabel('✅ Verify').setStyle(ButtonStyle.Success)
  );
  return { embeds: [embed], components: [row] };
}

export function buildTicketPanel() {
  const embed = baseEmbed(COLORS.info)
    .setTitle('🎫 KRYNEX Support · Tickets')
    .setDescription([
      'Need help? Open a **private ticket** — only you and the support team can read it.',
      '',
      ...Object.values(TICKET_TYPES).map(t => `${t.emoji} **${t.label}** — ${t.description}`),
      '',
      'One ticket per topic. Opening a ticket pings the Support team and creates a private channel for you.'
    ].join('\n'))
    .addFields(
      { name: '🔒 Closing a ticket', value: 'Use the **Close ticket** button inside the ticket. A full HTML transcript is sent privately to the ticket opener by DM and posted in the #ticket-logs channel before the channel is removed.', inline: false },
      { name: '⏱️ Response time', value: 'Support is usually online daily. Please include screenshots, error text and your KRYNEX version.', inline: false }
    )
    .setFooter({ text: 'KRYNEX · Ticket system' });
  const row = new ActionRowBuilder().addComponents(
    ...Object.values(TICKET_TYPES).map((t, i) => new ButtonBuilder()
      .setCustomId(`krynex:ticket:open:${t.key}`)
      .setLabel(`${t.emoji} ${t.label}`)
      .setStyle(i === 0 ? ButtonStyle.Primary : i === 1 ? ButtonStyle.Danger : ButtonStyle.Secondary))
  );
  return { embeds: [embed], components: [row] };
}

export function buildRulesPanel(channels = {}) {
  const embed = baseEmbed(COLORS.brand)
    .setTitle('📖 KRYNEX · Server Rules')
    .setDescription('Keep the community clean, helpful and safe. Breaking these rules leads to warnings, mutes, tickets or bans.')
    .addFields(
      ...RULES.map((r, i) => ({ name: `${i + 1}. ${r.title}`, value: r.text, inline: false })),
      { name: '🍯 Honeypot channel', value: `Never post in ${channelRef(channels, 'honeypot', '`#honeypot`')}. Any message there is treated as intentional rule-breaking and the author is removed automatically.`, inline: false }
    )
    .setFooter({ text: 'KRYNEX · Community rules' });
  return { embeds: [embed] };
}

export function buildWelcomePanel(channels = {}) {
  const site = siteUrl();
  const embed = baseEmbed(COLORS.ok)
    .setTitle('👋 Welcome to KRYNEX')
    .setDescription([
      'The official community for **KRYNEX** — a fast Roblox Lua executor with a live Luau workspace, script hub and signed automatic updates.',
      '',
      `🌐 **Website & signed downloads:** ${site}`,
      '📥 **One official download:** `KrynexLoader.exe` — it verifies signatures, installs WebView2 if needed and keeps KRYNEX updated.',
      '',
      `🚀 New here? The only verification point is ${channelRef(channels, 'verify', '`#verify`')} — press the button there to receive the **Member** role. Then read ${channelRef(channels, 'rules', '`#rules`')} and say hi in ${channelRef(channels, 'general', '`#general`')}.`
    ].join('\n'))
    .addFields(
      { name: '📡 Latest KRYNEX release', value: `[Signed release channel](${site}#release) · [Download](${site}#download)`, inline: true },
      { name: '🎫 Need help?', value: `Open a ticket in ${channelRef(channels, 'tickets', '`#tickets`')} — never post your account details publicly.`, inline: true }
    )
    .setFooter({ text: 'KRYNEX · Welcome' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('🌐 Open KRYNEX website').setStyle(ButtonStyle.Link).setURL(site)
  );
  return { embeds: [embed], components: [row] };
}

export function buildAnnouncementsPanel(channels = {}) {
  const site = siteUrl();
  const updatesId = channels.krynexUpdates || loadSetupResult()?.channels?.krynexUpdates || '';
  const embed = baseEmbed(COLORS.info)
    .setTitle('📢 KRYNEX · Announcements')
    .setDescription([
      'Official server news and release highlights live here.',
      '',
      `Signed KRYNEX builds are always published on [the official website](${site})${updatesId ? ` and automatically posted in <#${updatesId}> by the Update Feed bot` : ' and automatically posted in the updates channel by the Update Feed bot'}.`,
      '',
      'Only **Founder** and **Admin** can post here. **Members** can read and react to every announcement.'
    ].join('\n'))
    .setFooter({ text: 'KRYNEX · Announcements' });
  return { embeds: [embed] };
}

export function buildHoneypotBait() {
  // Deliberate bait posted by the bot inside the trap channel. It stays in
  // channel history (members get ReadMessageHistory) so a fresh member sees
  // the tempting offer, posts, and gets softbanned by onHoneypot().
  const embed = baseEmbed(COLORS.warn)
    .setTitle('🎁 DROP · FREE KRYNEX ACCESS KEYS')
    .setDescription([
      '**100 KRYNEX keys** just landed for the community. 🎉',
      '',
      'Type anything in this channel and **Krynex** will DM you your key automatically.',
      'First come, first served — the drop closes when the keys are gone.',
      '',
      '-# KRYNEX community drop · one message per account'
    ].join('\n'))
    .setFooter({ text: 'KRYNEX · Honeypot' });
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

export function buildGiveawayPanel(channels = {}) {
  const site = siteUrl();
  const embed = baseEmbed(COLORS.brand)
    .setTitle('🎉 KRYNEX · Giveaways')
    .setDescription([
      'Real community giveaways are posted here by the staff team — no fake winners, no bots, no fake accounts.',
      '',
      '**How to enter**',
      '• Press the **🎉 Enter Giveaway** button on an active giveaway post.',
      '• You need the **Member** role (Verify first) and can enter once per giveaway.',
      '• Keep the channel open — winners are drawn automatically when the timer ends.',
      '',
      '**For staff**',
      '`/giveaway start prize:<name> duration:<10m|2h|1d> winners:<n> [description:<text>]`',
      '`/giveaway end id:<id>` · `/giveaway reroll id:<id>` · `/giveaway list`'
    ].join('\n'))
    .addFields(
      { name: '🏆 Won a giveaway?', value: `Open a **🎉 Giveaway Won** ticket in ${channelRef(channels, 'tickets', '`#tickets`')} with your prize name and winner message link.`, inline: false },
      { name: '🌐 Website', value: `[${site.replace(/^https?:\/\//, '').replace(/\/$/, '')}](${site})`, inline: false }
    )
    .setFooter({ text: 'KRYNEX · Giveaways' });
  return { embeds: [embed] };
}

export const PING_ROLE_BUTTONS = [
  { id: 'krynex:ping:updates', role: 'Updates', label: '📡 KRYNEX updates' },
  { id: 'krynex:ping:roblox', role: 'Roblox', label: '🎮 Roblox updates' }
];

export function buildPingRoleRow() {
  return new ActionRowBuilder().addComponents(
    PING_ROLE_BUTTONS.map(b =>
      new ButtonBuilder().setCustomId(b.id).setLabel(b.label).setStyle(ButtonStyle.Secondary)
    )
  );
}

export function buildCommandsPanel() {
  const embed = baseEmbed(COLORS.info)
    .setTitle('🤖 KRYNEX · Bot Commands')
    .setDescription('Every KRYNEX bot command in one place. Slash commands only appear for staff roles whose permissions allow them.')
    .addFields(
      { name: '🛠️ Setup & verification', value: [
        '`/setup` — build or refresh the whole server (roles, channels, permissions, panels, AutoMod).',
        '`/setup preview:true` — preview the plan without changing anything.',
        '`/setup-status` — show the last applied setup and live protection state.',
        '`/verify-panel` · `/ticket-panel` · `/ticket-help` — refresh panels or show ticket/verification help.'
      ].join('\n'), inline: false },
      { name: '🛡️ Staff moderation', value: [
        '`/ban` · `/ipban` · `/unban` · `/banlist` · `/ipban-list` — bans (IP-ban keeps an internal alt-watch record; bots cannot see real IPs).',
        '`/kick` · `/timeout` · `/warn` · `/warnings` · `/delwarn` — member moderation.',
        '`/purge` · `/slowmode` · `/lock` · `/unlock` · `/hide` · `/unhide` · `/nick` · `/role` — channel & member tools.',
        '`/userinfo` · `/serverinfo` · `/help` — lookup and command reference.'
      ].join('\n'), inline: false },
      { name: '🎉 Giveaways', value: [
        '`/giveaway start` · `/giveaway end` · `/giveaway reroll` · `/giveaway list` — staff-run community giveaways (Manage Messages required).'
      ].join('\n'), inline: false },
      { name: '🚨 Security', value: [
        '`/security status` · `/security report` — lockdown state, hardening and threat log.',
        '`/security lockdown reason:<text>` · `/security unlock` — manual server lockdown.',
        '`/security raid enabled:<true|false> reason:<text>` — raid mode (lockdown + maximum join verification).',
        '`/security quarantine user:<member> reason:<text>` — strip roles + 24h timeout.',
        '`/security repair` — re-apply the setup after tampering or accidental deletions.'
      ].join('\n'), inline: false },
      { name: '📣 Invite & grow', value: [
        '`/invite` — your personal tracked invite link + copy-ready share text.',
        '`/invites [member]` — real join count and top-inviter leaderboard (actual Discord accounts only).'
      ].join('\n'), inline: false },
      { name: '✨ Always on', value: 'AutoMod · anti-spam · anti-raid · anti-nuke audit watcher · anti-bot join gate · honeypot · welcome messages · invite attribution · automatic channel/role repair.' },
      { name: '🔔 Ping roles', value: 'Press **📡 KRYNEX updates** or **🎮 Roblox updates** below to add or remove that notification role for yourself. No ping spam — toggle any time.' }
    )
    .setFooter({ text: 'KRYNEX · Commands' });
  return { embeds: [embed], components: [buildPingRoleRow()] };
}

async function upsertPanel(guild, channelId, key, payload, previous) {
  if (!channelId) return { error: `${key}: channel missing` };
  const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) return { error: `${key}: channel ${channelId} is not text based` };
  const prev = previous?.panels?.[key];
  if (prev?.messageId && prev.channelId === channelId) {
    try {
      const msg = await channel.messages.fetch(prev.messageId);
      await msg.edit(payload);
      return { channelId, messageId: msg.id, edited: true };
    } catch { /* message deleted — post it fresh below */ }
  }
  const msg = await channel.send(payload);
  return { channelId, messageId: msg.id, created: true };
}

export async function postPanels(guild, plan, result) {
  const previous = loadSetupResult();
  const channels = result.channelIds || {};
  const definitions = {
    verify: channels.verify && { channelId: channels.verify, payload: buildVerifyPanel(channels) },
    tickets: channels.tickets && { channelId: channels.tickets, payload: buildTicketPanel(channels) },
    rules: channels.rules && { channelId: channels.rules, payload: buildRulesPanel(channels) },
    welcome: channels.welcome && { channelId: channels.welcome, payload: buildWelcomePanel(channels) },
    announcements: channels.announcements && { channelId: channels.announcements, payload: buildAnnouncementsPanel(channels) },
    giveaways: channels.giveaways && { channelId: channels.giveaways, payload: buildGiveawayPanel(channels) },
    commands: channels.commands && { channelId: channels.commands, payload: buildCommandsPanel(channels) },
    honeypot: channels.honeypot && { channelId: channels.honeypot, payload: buildHoneypotBait() }
  };
  const panels = { ...(previous?.panels || {}) };
  const errors = [];
  for (const [key, def] of Object.entries(definitions)) {
    if (!def) { errors.push(`${key}: missing panel channel`); continue; }
    try {
      const res = await upsertPanel(guild, def.channelId, key, def.payload, previous);
      if (res.error) errors.push(res.error);
      else panels[key] = res;
    } catch (e) {
      errors.push(`${key}: ${errText(e)}`);
    }
  }
  return { panels, errors };
}
