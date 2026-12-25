/**
 * KRYNEX Security — server protection that runs on the main bot connection.
 *
 * Layers:
 *  - Anti-raid: AutoMod mention/spam rules + join-rate trigger (when the
 *    privileged GuildMembers intent is enabled) + /security raid mode.
 *  - Anti-nuke: audit-log watcher (GuildAuditLogEntryCreate, no privileged
 *    intent) catches unauthorized channel/role deletion, mass channel/role
 *    edits, mass bans/kicks, webhook creation, bot additions, AutoMod rule
 *    tampering, Administrator grants and lowered server hardening.
 *  - Response: strips all roles + 24h timeout (or kicks rogue bots), records
 *    the threat, alerts #mod-logs with Lift Lockdown / Status buttons, runs an
 *    automatic /setup repair for deleted channels/roles/overwrites and can
 *    engage lockdown/raid mode.
 *  - Anti-spam: message-rate, mention-flood and repeated-character detection
 *    with message deletion + timeout.
 *  - Anti-bot / join protection: hardened guild verification level, account-age
 *    gate on Verify, optional Unverified auto-role on join, lockdown blocks
 *    new verifications until staff unlocks.
 *  - Suspicious activity: full threat feed in data/security-store.json plus
 *    /security status and /security report.
 *
 * Note: the Setup bot login does not request GuildMembers (privileged), so
 * join-rate events only fire if the bot is later started with that intent
 * enabled in the Developer Portal. Everything else works with the current
 * Guilds + GuildMessages login.
 */
import {
  ActionRowBuilder, AuditLogEvent as AL, ButtonBuilder, ButtonStyle,
  ChannelType, EmbedBuilder, Events, GatewayIntentBits, GuildExplicitContentFilter,
  GuildVerificationLevel, MessageFlags, OverwriteType,
  PermissionFlagsBits as PF, SlashCommandBuilder
} from 'discord.js';
import { envBool, envInt, dataPath, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';
import { isFounderOrAdmin } from '../shared/staff.js';
import { matchKey } from './plan.js';
import { COLORS, hardenGuild } from './automation.js';
import { runSetup } from './run.js';

const log = makeLogger('security');
const store = new JsonStore(dataPath('security-store.json'), {
  guilds: {},
  counters: {},
  threats: []
});
const counters = new Map();
const messageRates = new Map();
const spamCooldown = new Map();
const repairTimers = new Map();
const attached = new WeakSet();
let counterTicks = 0;

const ADMIN_ONLY_BITS =
  PF.Administrator | PF.ManageGuild | PF.ManageRoles | PF.ManageChannels |
  PF.ManageWebhooks | PF.ManageEvents | PF.ManageThreads;

function errText(e) {
  return e && e.message ? e.message : String(e);
}

export function securityConfig() {
  return {
    windowMs: Math.max(10, envInt('KRYNEX_SEC_WINDOW_SEC', 60)) * 1000,
    lockdownWindowMs: Math.max(30, envInt('KRYNEX_SEC_LOCKDOWN_WINDOW_SEC', 300)) * 1000,
    lockdownAfter: Math.max(2, envInt('KRYNEX_SEC_LOCKDOWN_AFTER', 3)),
    channelDelete: 1,
    roleDelete: 1,
    overwrite: 2,
    automod: 1,
    botAdd: 1,
    adminRole: 1,
    webhook: 2,
    channelUpdate: Math.max(2, envInt('KRYNEX_SEC_CHANNEL_EDITS', 8)),
    channelCreate: Math.max(3, envInt('KRYNEX_SEC_CHANNEL_CREATES', 10)),
    roleUpdate: Math.max(2, envInt('KRYNEX_SEC_ROLE_EDITS', 6)),
    banAdd: Math.max(2, envInt('KRYNEX_SEC_BANS', 5)),
    kick: Math.max(2, envInt('KRYNEX_SEC_KICKS', 4)),
    prune: 2,
    emojiDelete: 2,
    guildUpdate: 1,
    quarantineMs: Math.max(1, envInt('KRYNEX_SEC_QUARANTINE_MIN', 1440)) * 60 * 1000,
    verifyMinAgeMs: Math.max(0, envInt('KRYNEX_VERIFY_MIN_AGE_HOURS', 24)) * 60 * 60 * 1000,
    spamWindowMs: Math.max(5, envInt('KRYNEX_SPAM_WINDOW_SEC', 10)) * 1000,
    spamCount: Math.max(4, envInt('KRYNEX_SPAM_COUNT', 8)),
    spamMentions: Math.max(3, envInt('KRYNEX_SPAM_MENTIONS', 6)),
    spamTimeoutMs: Math.max(60, envInt('KRYNEX_SPAM_TIMEOUT_SEC', 600)) * 1000,
    raidJoins: Math.max(3, envInt('KRYNEX_RAID_JOINS', 8)),
    raidWindowMs: Math.max(4, envInt('KRYNEX_RAID_WINDOW_SEC', 15)) * 1000,
    autoLockdown: envBool('KRYNEX_SEC_AUTO_LOCKDOWN', true),
    autoRepair: envBool('KRYNEX_SEC_AUTO_REPAIR', true)
  };
}

function state(guildId) {
  if (!store.data.guilds) store.data.guilds = {};
  if (!store.data.guilds[guildId]) {
    store.data.guilds[guildId] = {
      lockdown: false, raid: false, lockdownState: null,
      quarantine: [], events: [], stats: { threats: 0, lockdowns: 0, spam: 0, quarantines: 0, repairs: 0 }
    };
  }
  const s = store.data.guilds[guildId];
  if (!Array.isArray(s.quarantine)) s.quarantine = [];
  if (!Array.isArray(s.events)) s.events = [];
  if (!s.stats) s.stats = { threats: 0, lockdowns: 0, spam: 0, quarantines: 0, repairs: 0 };
  return s;
}

export function isLockedDown(guildId) {
  return !!state(guildId).lockdown;
}

export function isRaid(guildId) {
  return !!state(guildId).raid;
}

/**
 * Sliding-window counter. `hit(key, now)` returns how many hits happened in
 * the last window. Pure enough to unit-test without Discord.
 */
export function createWindowCounter({ pruneAt = 500 } = {}) {
  const buckets = new Map();
  return {
    hit(key, now, windowMs) {
      const arr = (buckets.get(key) || []).filter(t => now - t < windowMs);
      arr.push(now);
      buckets.set(key, arr);
      if (buckets.size > pruneAt) {
        for (const [k, v] of buckets) {
          if (!v.some(t => now - t < 24 * 60 * 60 * 1000)) buckets.delete(k);
        }
      }
      return arr.length;
    },
    reset(key) { buckets.delete(key); },
    clear() { buckets.clear(); }
  };
}

const windowCounter = createWindowCounter();

export function hasAdminOnlyPermissions(bits) {
  const b = typeof bits === 'bigint' ? bits : BigInt(bits || 0);
  return (b & ADMIN_ONLY_BITS) !== 0n;
}

export function roleEscalates(changes) {
  for (const c of changes || []) {
    if (!c || c.key !== 'permissions') continue;
    const before = BigInt(c.old_value ?? 0);
    const after = BigInt(c.new_value ?? 0);
    if (((after & ~before) & ADMIN_ONLY_BITS) !== 0n) return true;
  }
  return false;
}

export function addedRoleIds(changes) {
  const out = new Set();
  if (!Array.isArray(changes)) return out;
  for (const c of changes) {
    if (!c) continue;
    if ((c.key === '$add' || c.key === 'roles') && Array.isArray(c.new_value)) {
      const oldIds = c.key === 'roles' && Array.isArray(c.old_value) ? new Set(c.old_value.map(r => r.id)) : new Set();
      for (const r of c.new_value) if (r && r.id && !oldIds.has(r.id)) out.add(String(r.id));
    }
  }
  return out;
}

/**
 * Which audit actions matter, and how many hits within the window trigger a
 * response. Founder/owner are never monitored; Admin/Member actions are.
 * `lock: true` means the response also engages automatic lockdown.
 */
export function auditRule(action, cfg = securityConfig()) {
  const rules = {
    [AL.ChannelDelete]: { kind: 'channelDelete', label: 'Mass channel deletion', limit: Math.max(2, envInt('KRYNEX_SEC_CHANNEL_DELETES', 2)), repair: true, lock: true },
    [AL.RoleDelete]: { kind: 'roleDelete', label: 'Mass role deletion', limit: Math.max(2, envInt('KRYNEX_SEC_ROLE_DELETES', 2)), repair: true, lock: true },
    [AL.ChannelUpdate]: { kind: 'channelUpdate', label: 'Mass channel edits', limit: cfg.channelUpdate, repair: true, lock: false },
    [AL.ChannelCreate]: { kind: 'channelCreate', label: 'Mass channel creation', limit: cfg.channelCreate, repair: false, lock: false },
    [AL.ChannelOverwriteUpdate]: { kind: 'overwrite', label: 'Mass channel permission tampering', limit: Math.max(2, envInt('KRYNEX_SEC_OVERWRITE_EDITS', 6)), repair: true, lock: true },
    [AL.ChannelOverwriteCreate]: { kind: 'overwrite', label: 'Mass channel permission tampering', limit: Math.max(2, envInt('KRYNEX_SEC_OVERWRITE_EDITS', 6)), repair: true, lock: true },
    [AL.ChannelOverwriteDelete]: { kind: 'overwrite', label: 'Mass channel permission tampering', limit: Math.max(2, envInt('KRYNEX_SEC_OVERWRITE_EDITS', 6)), repair: true, lock: true },
    [AL.RoleUpdate]: { kind: 'roleUpdate', label: 'Mass role edits', limit: cfg.roleUpdate, repair: true, lock: false },
    [AL.MemberBanAdd]: { kind: 'banAdd', label: 'Mass bans', limit: cfg.banAdd, repair: false, lock: false },
    [AL.MemberKick]: { kind: 'kick', label: 'Mass kicks', limit: cfg.kick, repair: false, lock: false },
    [AL.MemberPrune]: { kind: 'prune', label: 'Mass prune', limit: cfg.prune, repair: false, lock: false },
    [AL.WebhookCreate]: { kind: 'webhook', label: 'Unauthorized webhook', limit: 1, repair: false, lock: false },
    [AL.WebhookUpdate]: { kind: 'webhook', label: 'Webhook tampering', limit: 3, repair: false, lock: false },
    [AL.WebhookDelete]: { kind: 'webhook', label: 'Webhook tampering', limit: 3, repair: false, lock: false },
    [AL.BotAdd]: { kind: 'botAdd', label: 'Unauthorized bot added', limit: 1, repair: false, lock: false },
    [AL.AutoModerationRuleCreate]: { kind: 'automod', label: 'Unauthorized AutoMod rule', limit: 1, repair: true, lock: true },
    [AL.AutoModerationRuleUpdate]: { kind: 'automod', label: 'AutoMod rule tampered', limit: 1, repair: true, lock: true },
    [AL.AutoModerationRuleDelete]: { kind: 'automod', label: 'AutoMod rule deleted', limit: 1, repair: true, lock: true },
    [AL.EmojiDelete]: { kind: 'emojiDelete', label: 'Mass emoji deletion', limit: cfg.emojiDelete, repair: false, lock: false },
    [AL.GuildUpdate]: { kind: 'guildUpdate', label: 'Server settings tampered', limit: 1, repair: true, lock: true },
    [AL.MemberRoleUpdate]: { kind: 'adminRole', label: 'Administrator role granted', limit: 1, repair: false, lock: true }
  };
  return rules[action] || null;
}

function roleIdFor(guild, name) {
  const saved = loadSetupResult();
  if (saved && saved.guildId === guild.id && saved.roles && saved.roles[name]) return saved.roles[name];
  const key = String(name).toLowerCase();
  const hit = guild.roles.cache.find(r => String(matchKey(r.name)).toLowerCase() === key);
  return hit ? hit.id : null;
}

function trustedRoleIds(guild) {
  return new Set([roleIdFor(guild, 'Founder')].filter(Boolean));
}

export function isTrustedExecutor(guild, client, userId) {
  if (!userId) return true; // Discord system action
  if (client && client.user && userId === client.user.id) return true;
  if (userId === guild.ownerId) return true;
  const member = guild.members?.cache?.get(userId);
  if (!member) return false;
  const trusted = trustedRoleIds(guild);
  return member.roles?.cache ? [...trusted].some(id => member.roles.cache.has(id)) : false;
}

export function isTrustedMember(guild, client, member) {
  return isTrustedExecutor(guild, client, member?.id);
}

export function guildHardeningLowered(guild, changes) {
  for (const c of changes || []) {
    if (!c) continue;
    if (c.key === 'verification_level') {
      const after = Number(c.new_value);
      if (Number.isFinite(after) && after < GuildVerificationLevel.High) return true;
    }
    if (c.key === 'explicit_content_filter') {
      const after = Number(c.new_value);
      if (Number.isFinite(after) && after < GuildExplicitContentFilter.AllMembers) return true;
    }
    if (c.key === 'mfa_level') {
      const after = Number(c.new_value);
      if (Number.isFinite(after) && after < 1) return true;
    }
  }
  return false;
}

/** Harden the guild's built-in raid gates (called by /setup and by repairs). */
export { hardenGuild };

async function securityLog(guild, embed) {
  const saved = loadSetupResult();
  const logId = saved && saved.guildId === guild.id ? saved.channels?.modLogs : null;
  const ch = (logId && guild.channels.cache.get(logId)) || guild.channels.cache.find(c => /mod-logs/.test(c.name || ''));
  if (ch && ch.isTextBased?.()) {
    try {
      await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
      return true;
    } catch (e) {
      log.warn('mod-logs alert failed:', errText(e));
    }
  }
  try {
    const owner = await guild.fetchOwner();
    await owner.send({ embeds: [embed] });
    return true;
  } catch (e) {
    log.warn('owner fallback alert failed:', errText(e));
  }
  return false;
}

export function threatEmbed(info, guild) {
  const embed = new EmbedBuilder()
    .setColor(COLORS.danger)
    .setTitle(`🚨 Security · ${info.type}`)
    .setDescription(info.detail)
    .setTimestamp();
  if (guild) {
    embed.addFields(
      { name: 'Server', value: `${guild.name} (\`${guild.id}\`)`, inline: true },
      { name: 'Response', value: info.action || 'alerted staff', inline: true }
    );
  }
  if (info.actorTag || info.actorId) {
    embed.addFields({ name: 'Actor', value: `${info.actorTag || 'unknown'}${info.actorId ? ` (<@${info.actorId}>)` : ''}`, inline: false });
  }
  return embed;
}

function lockdownRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('krynex:security:unlock').setLabel('🔓 Lift Lockdown').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('krynex:security:status').setLabel('🛡️ Security Status').setStyle(ButtonStyle.Secondary)
  );
}

async function recordThreat(guild, info) {
  const s = state(guild.id);
  const entry = {
    at: new Date().toISOString(),
    type: info.type,
    detail: String(info.detail || '').slice(0, 500),
    actorId: info.actorId || null,
    actorTag: info.actorTag || null,
    action: info.action || null
  };
  s.events.unshift(entry);
  if (s.events.length > 50) s.events.length = 50;
  s.stats.threats = (s.stats.threats || 0) + 1;
  store.flush();
  return entry;
}

/** Strip every role, time out for 24h; rogue bots get kicked. */
export async function neutralizeMember(guild, member, reason) {
  if (!member) return { ok: false, action: 'member not found' };
  if (member.id === guild.ownerId) return { ok: false, action: 'skipped (server owner)' };
  if (member.user && member.user.bot) {
    if (!member.kickable) return { ok: false, action: 'rogue bot not kickable (role too high)' };
    try {
      await member.kick(reason);
      return { ok: true, action: 'rogue bot kicked' };
    } catch (e) {
      return { ok: false, action: `bot kick failed: ${errText(e)}` };
    }
  }
  const roles = [...member.roles.cache.values()].filter(r => r.id !== guild.id && r.editable);
  const stripped = [];
  try {
    for (const role of roles) {
      await member.roles.remove(role, reason).catch(() => {});
      stripped.push(role.name);
    }
  } catch (e) {
    log.warn('role strip failed:', errText(e));
  }
  let timedOut = false;
  if (member.moderatable) {
    timedOut = await member.timeout(securityConfig().quarantineMs, reason).then(() => true).catch(() => false);
  }
  return {
    ok: stripped.length > 0 || timedOut,
    action: `stripped ${stripped.length} role(s)${timedOut ? ' + 24h timeout' : ''}`,
    stripped,
    timedOut
  };
}

async function publishThreat(guild, info) {
  await recordThreat(guild, info);
  const sent = await securityLog(guild, threatEmbed(info, guild));
  return sent;
}

// ── lockdown / raid mode ────────────────────────────────────────────────

async function setChannelView(channel, roleId, value, reason) {
  await channel.permissionOverwrites.edit(roleId, { ViewChannel: value }, { type: OverwriteType.Role, reason });
}

export async function enableLockdown(guild, { by = 'KRYNEX Security', reason = 'Suspicious activity', raid = false, silent = false } = {}) {
  const s = state(guild.id);
  if (s.lockdown) {
    if (raid && !s.raid) { s.raid = true; store.flush(); }
    return { changed: false, already: true };
  }
  const roles = ['@everyone', 'Unverified', 'Member']
    .map(name => ({ name, id: name === '@everyone' ? guild.id : roleIdFor(guild, name) }))
    .filter(r => r.id);
  const before = [];
  for (const channel of guild.channels.cache.values()) {
    if (channel.type === ChannelType.GuildCategory) continue;
    if (!channel.permissionOverwrites) continue;
    for (const role of roles) {
      const ow = channel.permissionOverwrites.cache.get(role.id);
      const allow = ow ? BigInt(ow.allow.bitfield) : 0n;
      const deny = ow ? BigInt(ow.deny.bitfield) : 0n;
      const allowed = (allow & PF.ViewChannel) === PF.ViewChannel;
      if (!allowed) continue; // already hidden from this role
      const prev = ow ? ((deny & PF.ViewChannel) === PF.ViewChannel ? 'deny' : 'allow') : 'none';
      try {
        await setChannelView(channel, role.id, false, `Lockdown: ${reason}`);
        before.push({ channelId: channel.id, roleId: role.id, prev });
      } catch (e) {
        log.warn(`lockdown overwrite failed on #${channel.name}:`, errText(e));
      }
    }
  }
  let prevLevel = null;
  const wantedLevel = raid ? GuildVerificationLevel.VeryHigh : GuildVerificationLevel.High;
  if (Number(guild.verificationLevel ?? 0) < wantedLevel) {
    prevLevel = guild.verificationLevel ?? null;
    await guild.edit({ verificationLevel: wantedLevel }, `Lockdown/raid: ${reason}`).catch(e => log.warn('lockdown verification edit failed:', errText(e)));
  }
  s.lockdown = true;
  s.raid = !!raid;
  s.lockdownState = { startedAt: new Date().toISOString(), by, reason, before, prevLevel };
  s.stats.lockdowns = (s.stats.lockdowns || 0) + 1;
  store.flush();
  if (!silent) {
    const embed = new EmbedBuilder()
      .setColor(COLORS.danger)
      .setTitle(raid ? '🚨 RAID MODE ACTIVE' : '🔒 SERVER LOCKDOWN')
      .setDescription([
        `**By:** ${by}`,
        `**Reason:** ${reason}`,
        `**Channels hidden:** ${before.length} overwrite(s) across member roles`,
        '',
        'Member channels and Verify are temporarily hidden and join verification is raised to the maximum level. Staff actions and AutoMod stay active.',
        'Press **Lift Lockdown** below when the raid is over (staff with Manage Server / Administrator).'
      ].join('\n'))
      .setFooter({ text: 'KRYNEX Security' })
      .setTimestamp();
    await securityLog(guild, embed).catch(() => {});
    const logId = loadSetupResult()?.channels?.modLogs;
    const ch = (logId && guild.channels.cache.get(logId)) || guild.channels.cache.find(c => /mod-logs/.test(c.name || ''));
    if (ch && ch.isTextBased?.()) await ch.send({ components: [lockdownRow()] }).catch(() => {});
  }
  return { changed: true, overwrites: before.length, raid: !!raid };
}

export async function disableLockdown(guild, { by = 'KRYNEX Security', reason = 'Manual unlock' } = {}) {
  const s = state(guild.id);
  if (!s.lockdown) return { changed: false };
  const saved = s.lockdownState || {};
  for (const item of saved.before || []) {
    const ch = guild.channels.cache.get(item.channelId);
    if (!ch || !ch.permissionOverwrites) continue;
    const value = item.prev === 'allow' ? true : item.prev === 'deny' ? false : null;
    try {
      await setChannelView(ch, item.roleId, value, `Unlock: ${reason}`);
    } catch (e) {
      log.warn('unlock overwrite restore failed:', errText(e));
    }
  }
  if (saved.prevLevel !== null && saved.prevLevel !== undefined) {
    const prev = Number(saved.prevLevel);
    const level = Number.isFinite(prev) ? Math.max(prev, GuildVerificationLevel.High) : GuildVerificationLevel.High;
    await guild.edit({ verificationLevel: Math.min(level, GuildVerificationLevel.VeryHigh) }, `Unlock: ${reason}`).catch(e => log.warn('unlock verification restore failed:', errText(e)));
  }
  s.lockdown = false;
  s.raid = false;
  s.lockdownState = null;
  store.flush();
  await securityLog(guild, new EmbedBuilder()
    .setColor(COLORS.ok)
    .setTitle('🔓 Lockdown lifted')
    .setDescription(`**By:** ${by}\n**Reason:** ${reason}\n\nMember channels and Verify are visible again.`)
    .setTimestamp()).catch(() => {});
  return { changed: true, restored: (saved.before || []).length };
}

// ── automatic repair ────────────────────────────────────────────────────

export function scheduleRepair(client, guild, reason) {
  if (!securityConfig().autoRepair) return false;
  const key = `${guild.id}:${client?.user?.id || 'bot'}`;
  if (repairTimers.has(key)) return true;
  const t = setTimeout(async () => {
    repairTimers.delete(key);
    try {
      const s = state(guild.id);
      const res = await runSetup(guild, { inviteBots: false, appliedBy: { id: client?.user?.id || '0', tag: `${client?.user?.tag || 'KRYNEX'} Security auto-repair` } });
      s.stats.repairs = (s.stats.repairs || 0) + 1;
      s.events.unshift({ at: new Date().toISOString(), type: 'auto-repair', detail: `Restored channels/roles/overwrites after: ${reason}`, action: `created ${res.result.channelsCreated?.length || 0} channels, ${res.result.rolesCreated?.length || 0} roles` });
      if (s.events.length > 50) s.events.length = 50;
      store.flush();
      log.info(`auto-repair complete for ${guild.id}: ${reason}`);
    } catch (e) {
      log.warn('auto-repair failed:', errText(e));
    }
  }, 3000);
  if (typeof t.unref === 'function') t.unref();
  repairTimers.set(key, t);
  return true;
}

// ── raid / join protection ──────────────────────────────────────────────

async function handleMemberAdd(client, member) {
  const guild = member.guild;
  const cfg = securityConfig();
  const s = state(guild.id);
  const now = Date.now();
  const autoUnverified = roleIdFor(guild, 'Unverified');
  if (autoUnverified && member.roles && !member.roles.cache.has(autoUnverified)) {
    await member.roles.add(autoUnverified, 'KRYNEX join protection: Unverified until Verify').catch(() => {});
  }
  if (isTrustedMember(guild, client, member)) return;
  const joins = windowCounter.hit(`${guild.id}:__joins`, now, cfg.raidWindowMs);
  if (joins >= cfg.raidJoins) {
    await publishThreat(guild, {
      type: 'Raid detected (join flood)',
      detail: `**${joins} joins** in ${Math.round(cfg.raidWindowMs / 1000)}s — engaging raid mode automatically.`,
      actorId: member.id, actorTag: member.user?.tag,
      action: 'raid mode + lockdown enabled'
    });
    await enableLockdown(guild, { by: 'Join Protection', reason: `${joins} joins in ${Math.round(cfg.raidWindowMs / 1000)}s`, raid: true, silent: true });
    return;
  }
  if (s.raid || s.lockdown) {
    const age = now - (member.user?.createdTimestamp || now);
    const minAge = cfg.verifyMinAgeMs || 24 * 3600 * 1000;
    if (age < minAge && member.kickable) {
      await member.kick(s.raid ? 'KRYNEX raid protection: new account during raid' : 'KRYNEX lockdown: new account').catch(() => {});
    }
  }
}

async function handleAutoModExecution(execution, client) {
  const guild = execution.guild;
  if (!guild) return;
  const cfg = securityConfig();
  const now = Date.now();
  const userId = execution.userId;
  if (isTrustedExecutor(guild, client, userId)) return;
  const hits = windowCounter.hit(`${guild.id}:${userId}:automod`, now, cfg.windowMs);
  const member = guild.members.cache.get(userId) || await guild.members.fetch(userId).catch(() => null);
  if (hits >= 3) {
    let action = 'alerted staff';
    if (member) {
      const res = await neutralizeMember(guild, member, 'KRYNEX Security: repeated AutoMod triggers (spam/mention raid)');
      action = res.action;
    }
    await publishThreat(guild, {
      type: 'AutoMod spam / mention flood',
      detail: `AutoMod triggered **${hits}×** for ${member ? member.user.tag : `<@${userId}>`} in ${Math.round(cfg.windowMs / 1000)}s.`,
      actorId: userId, actorTag: member?.user?.tag, action
    });
  }
}

// ── message anti-spam ───────────────────────────────────────────────────

async function handleSpamMessage(client, message) {
  if (!message.guild || message.author?.bot || message.webhookId) return;
  const guild = message.guild;
  if (isTrustedExecutor(guild, client, message.author.id)) return;
  const cfg = securityConfig();
  const now = Date.now();
  const key = `${guild.id}:${message.author.id}`;
  const arr = (messageRates.get(key) || []).filter(t => now - t < cfg.spamWindowMs);
  arr.push(now);
  messageRates.set(key, arr);
  if (messageRates.size > 2000) {
    for (const [k, v] of messageRates) if (!v.some(t => now - t < 120000)) messageRates.delete(k);
  }
  const mentions = (message.mentions?.users?.size || 0) + (message.mentions?.roles?.size || 0);
  const repeated = /(.)\1{29,}/.test(String(message.content || ''));
  if (arr.length < cfg.spamCount && mentions < cfg.spamMentions && !repeated) return;
  if ((spamCooldown.get(key) || 0) > now) return;
  spamCooldown.set(key, now + cfg.spamTimeoutMs);
  await message.delete().catch(() => {});
  const member = message.member || await guild.members.fetch(message.author.id).catch(() => null);
  let action = 'message deleted';
  if (member && member.moderatable) {
    const ok = await member.timeout(cfg.spamTimeoutMs, 'KRYNEX Security: spam / mention flood').then(() => true).catch(() => false);
    if (ok) action = `message deleted + ${Math.round(cfg.spamTimeoutMs / 60000)}m timeout`;
  }
  const s = state(guild.id);
  s.stats.spam = (s.stats.spam || 0) + 1;
  store.flush();
  await publishThreat(guild, {
    type: 'Spam / mention flood',
    detail: `**${message.author.tag}** sent **${arr.length} messages** in ${Math.round(cfg.spamWindowMs / 1000)}s in <#${message.channelId}> (${mentions} mentions).`,
    actorId: message.author.id, actorTag: message.author.tag, action
  });
}

// ── audit log watcher ───────────────────────────────────────────────────

async function handleAudit(client, entry) {
  const guild = entry.guild;
  if (!guild) return;
  const cfg = securityConfig();
  const rule = auditRule(entry.action, cfg);
  if (!rule) return;
  if (isTrustedExecutor(guild, client, entry.executorId)) return;
  const now = Date.now();
  const actor = entry.executorId ? await guild.members.fetch(entry.executorId).catch(() => null) : null;
  if (actor && isTrustedMember(guild, client, actor)) return;

  let limit = rule.limit;
  let detail = rule.label;
  let extra = '';

  if (entry.action === AL.MemberRoleUpdate) {
    const ids = addedRoleIds(entry.changes);
    const dangerous = [];
    for (const id of ids) {
      const role = guild.roles.cache.get(id) || await guild.roles.fetch(id).catch(() => null);
      if (role && hasAdminOnlyPermissions(role.permissions.bitfield ?? role.permissions)) dangerous.push(role);
    }
    if (!dangerous.length) return; // ordinary role changes (Moderator etc.) are fine
    detail = `Unauthorized admin role grant: ${dangerous.map(r => `**${r.name}**`).join(', ')}`;
    limit = 1;
    if (entry.targetId) {
      const target = await guild.members.fetch(entry.targetId).catch(() => null);
      if (target && !isTrustedMember(guild, client, target)) {
        for (const role of dangerous) {
          if (role.editable) await target.roles.remove(role, 'KRYNEX Security: unauthorized admin role grant').catch(() => {});
        }
        extra = ' + granted role removed';
      }
    }
  } else if (entry.action === AL.RoleUpdate || entry.action === AL.RoleCreate) {
    if (!roleEscalates(entry.changes)) return;
    detail = 'Dangerous permissions added to a role';
    limit = 1;
    if (entry.targetId) {
      const role = guild.roles.cache.get(entry.targetId) || await guild.roles.fetch(entry.targetId).catch(() => null);
      if (role && role.editable) {
        const current = BigInt(role.permissions.bitfield ?? role.permissions);
        const cleaned = current & ~ADMIN_ONLY_BITS;
        if (current !== cleaned) {
          await role.setPermissions(cleaned, 'KRYNEX Security: stripped unauthorized admin permissions').catch(() => {});
          extra = ' + dangerous permissions stripped';
        }
      }
    }
  } else if (entry.action === AL.GuildUpdate) {
    if (!guildHardeningLowered(guild, entry.changes)) return;
    detail = 'Server verification / content filter was lowered';
    limit = 1;
    await hardenGuild(guild);
    extra = ' + hardening restored';
  } else if (entry.action === AL.BotAdd) {
    const botMember = entry.targetId ? await guild.members.fetch(entry.targetId).catch(() => null) : null;
    if (botMember && (botMember.id === client.user?.id)) return;
    detail = `Unauthorized bot added: ${botMember ? botMember.user.tag : entry.targetId}`;
    limit = 1;
    if (botMember) {
      const res = await neutralizeMember(guild, botMember, 'KRYNEX Security: unauthorized bot addition');
      extra = ` + ${res.action}`;
    }
  } else if (entry.action === AL.WebhookCreate) {
    const wh = await guild.fetchWebhooks().then(map => map.get(entry.targetId)).catch(() => null);
    if (wh) {
      const ok = await wh.delete('KRYNEX Security: unauthorized webhook').then(() => true).catch(() => false);
      extra = ok ? ' + webhook deleted' : ' + webhook could not be deleted';
    }
  }

  const hits = windowCounter.hit(`${guild.id}:${entry.executorId || 'system'}:${rule.kind}`, now, cfg.windowMs);
  if (hits < limit) return;

  const actorTag = actor?.user?.tag || null;
  let action = 'alerted staff';
  if (actor) {
    const res = await neutralizeMember(guild, actor, `KRYNEX Security: ${detail}${extra}`);
    action = res.action;
  } else if (entry.executorId) {
    action = 'actor could not be resolved (manual review needed)';
  }

  const lockdown = cfg.autoLockdown && !!rule.lock;
  await publishThreat(guild, {
    type: rule.label,
    detail: `${detail}${hits > 1 ? ` — ${hits}× in ${Math.round(cfg.windowMs / 1000)}s` : ''}`,
    actorId: entry.executorId || null, actorTag,
    action: action + (lockdown ? ' + lockdown' : '')
  });
  if (lockdown) {
    await enableLockdown(guild, { by: 'Auto Protection', reason: `${rule.label} by ${actorTag || entry.executorId || 'unknown'}`, raid: true, silent: true });
  }
  if (rule.repair) scheduleRepair(client, guild, detail);
}

// ── welcome ─────────────────────────────────────────────────────────────

export async function announceWelcome(guild, member) {
  const saved = loadSetupResult();
  const welcomeId = saved && saved.guildId === guild.id ? saved.channels?.welcome : null;
  const generalId = saved && saved.guildId === guild.id ? saved.channels?.general : null;
  const ch = (welcomeId && guild.channels.cache.get(welcomeId))
    || guild.channels.cache.find(c => /welcome/.test(c.name || ''))
    || (generalId && guild.channels.cache.get(generalId))
    || guild.channels.cache.find(c => c.type === ChannelType.GuildText && /general/.test(matchKey(c.name || '').toLowerCase()));
  if (!ch || !ch.isTextBased?.()) return false;
  try {
    await ch.send({
      content: `Welcome, ${member}! 🎉`,
      allowedMentions: { users: [member.id] },
      embeds: [new EmbedBuilder()
        .setColor(COLORS.brand)
        .setTitle('👋 A new member joined the bench')
        .setDescription([
          `**${member.user.tag}** just verified and unlocked the server.`,
          '',
          'Say hi in <#general>, grab the rules, and join the next giveaway.',
          'Latest signed build: the official KRYNEX website.'
        ].join('\n').replace('<#general>', saved?.channels?.general ? `<#${saved.channels.general}>` : '`#general`'))
        .setThumbnail(member.user.displayAvatarURL?.({ size: 128 }) || null)
        .setFooter({ text: 'KRYNEX · Welcome' })]
    });
    return true;
  } catch (e) {
    log.warn('welcome message failed:', errText(e));
    return false;
  }
}

// ── slash command ───────────────────────────────────────────────────────

export const securityCommands = [
  new SlashCommandBuilder()
    .setName('security')
    .setDescription('🛡️ KRYNEX Security — status, lockdown, raid mode, quarantine and repair.')
    .setDefaultMemberPermissions(PF.Administrator)
    .addSubcommand(s => s.setName('status').setDescription('Show lockdown state, hardening and protection thresholds.'))
    .addSubcommand(s => s.setName('report').setDescription('Show the latest suspicious activity and threat log.'))
    .addSubcommand(s => s.setName('lockdown').setDescription('🔒 Hide member channels and Verify until unlocked.')
      .addStringOption(o => o.setName('reason').setDescription('Why are you locking down?')))
    .addSubcommand(s => s.setName('unlock').setDescription('🔓 Lift lockdown / raid mode and restore channel access.'))
    .addSubcommand(s => s.setName('raid').setDescription('🚨 Toggle raid mode (lockdown + maximum join verification).')
      .addBooleanOption(o => o.setName('enabled').setDescription('true = raid mode on, false = raid mode off').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason for raid mode')))
    .addSubcommand(s => s.setName('quarantine').setDescription('⛔ Strip all roles and time out a member for 24h.')
      .addUserOption(o => o.setName('user').setDescription('Member to quarantine').setRequired(true))
      .addStringOption(o => o.setName('reason').setDescription('Reason')))
    .addSubcommand(s => s.setName('repair').setDescription('🧰 Re-apply the KRYNEX setup to restore channels, roles and overwrites.'))
];

export async function buildStatusEmbed(guild, client) {
  const intents = client?.options?.intents;
  const hasMembers = !!(intents && typeof intents.has === 'function' && intents.has(GatewayIntentBits.GuildMembers));
  const hasContent = !!(intents && typeof intents.has === 'function' && intents.has(GatewayIntentBits.MessageContent));
  const s = state(guild.id);
  const cfg = securityConfig();
  const autoMod = guild.autoModerationRules?.cache?.size ?? '—';
  const embed = new EmbedBuilder()
    .setColor(s.lockdown ? COLORS.danger : COLORS.ok)
    .setTitle('🛡️ KRYNEX Security · Status')
    .addFields(
      { name: 'Mode', value: s.raid ? '🚨 RAID MODE' : s.lockdown ? '🔒 LOCKDOWN' : '✅ Normal protection', inline: true },
      { name: 'Verification level', value: String(guild.verificationLevel ?? '—'), inline: true },
      { name: 'Content filter', value: String(guild.explicitContentFilter ?? '—'), inline: true },
      { name: 'AutoMod rules', value: String(autoMod), inline: true },
      { name: 'Threats handled', value: String(s.stats.threats || 0), inline: true },
      { name: 'Lockdowns', value: String(s.stats.lockdowns || 0), inline: true },
      { name: 'Thresholds', value: `per ${Math.round(cfg.windowMs / 1000)}s: channel deletes ${auditRule(AL.ChannelDelete, cfg).limit} · edits ${cfg.channelUpdate} · role edits ${cfg.roleUpdate} · overwrite edits ${auditRule(AL.ChannelOverwriteUpdate, cfg).limit} · bans ${cfg.banAdd} · kicks ${cfg.kick}`, inline: false },
      { name: 'Spam filter', value: `${cfg.spamCount} msgs / ${Math.round(cfg.spamWindowMs / 1000)}s · ${cfg.spamMentions} mentions · timeout ${Math.round(cfg.spamTimeoutMs / 60000)}m`, inline: false },
      { name: 'Verify gate', value: `accounts ≥ ${Math.round(cfg.verifyMinAgeMs / 3600000)}h · join/raid events: ${hasMembers ? 'on (GuildMembers)' : 'off — enable Server Members Intent + KRYNEX_ENABLE_GUILD_MEMBERS=true'}`, inline: false },
      { name: 'Gateway spam filter', value: `active — ${cfg.spamCount} msgs / ${Math.round(cfg.spamWindowMs / 1000)}s · ${cfg.spamMentions} mentions${hasContent ? '' : ' (mention/content rules need Message Content Intent)'}`, inline: false }
    )
    .setTimestamp()
    .setFooter({ text: 'KRYNEX · Security' });
  if (s.quarantine.length) {
    embed.addFields({ name: 'Recent quarantine', value: s.quarantine.slice(0, 5).map(q => `<@${q.userId}> · ${q.action}`).join('\n'), inline: false });
  }
  return embed;
}

export function securityStats() {
  const guilds = Object.values(store.data.guilds || {});
  return {
    guilds: guilds.length,
    lockdowns: guilds.filter(g => g.lockdown).length,
    threats: guilds.reduce((n, g) => n + (g.stats?.threats || 0), 0),
    quarantined: guilds.reduce((n, g) => n + (g.quarantine?.length || 0), 0)
  };
}

export function buildReportEmbed(guild) {
  const s = state(guild.id);
  const lines = s.events.slice(0, 15).map(e => {
    const ts = Math.floor(new Date(e.at).getTime() / 1000);
    return `• <t:${ts}:R> **${e.type}** — ${e.detail}${e.actorTag ? ` · \`${e.actorTag}\`` : ''}${e.action ? ` · _${e.action}_` : ''}`;
  });
  return new EmbedBuilder()
    .setColor(COLORS.warn)
    .setTitle('📋 KRYNEX Security · Recent activity')
    .setDescription(lines.join('\n').slice(0, 4000) || 'No suspicious activity recorded yet.')
    .setTimestamp()
    .setFooter({ text: 'KRYNEX · Security' });
}

async function handleSecurityCommand(interaction, client) {
  const guild = interaction.guild;
  if (!guild) return interaction.reply({ content: 'Use this command inside the server.', flags: MessageFlags.Ephemeral });
  const member = await guild.members.fetch(interaction.user.id).catch(() => interaction.member);
  if (!isFounderOrAdmin(member, guild)) {
    return interaction.reply({ content: '🛡️ Only Founder and Admin can use KRYNEX Security.', flags: MessageFlags.Ephemeral });
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'status') {
    return interaction.reply({ embeds: [await buildStatusEmbed(guild, client)], flags: MessageFlags.Ephemeral });
  }
  if (sub === 'report') {
    return interaction.reply({ embeds: [buildReportEmbed(guild)], flags: MessageFlags.Ephemeral });
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const by = interaction.user.tag;
  if (sub === 'lockdown') {
    const reason = interaction.options.getString('reason')?.trim() || 'Manual lockdown by staff';
    const res = await enableLockdown(guild, { by, reason, raid: false });
    return interaction.editReply({ content: res.already ? '🔒 Server is already locked down.' : `🔒 Lockdown active — ${res.overwrites} channel overwrite(s) hidden. Staff were alerted in the mod logs.` });
  }
  if (sub === 'unlock') {
    const res = await disableLockdown(guild, { by, reason: 'Manual unlock by staff' });
    return interaction.editReply({ content: res.changed ? `🔓 Lockdown lifted — ${res.restored} overwrite(s) restored.` : '✅ Server is not in lockdown.' });
  }
  if (sub === 'raid') {
    const enabled = interaction.options.getBoolean('enabled', true);
    const reason = interaction.options.getString('reason')?.trim() || (enabled ? 'Manual raid mode by staff' : 'Raid mode ended by staff');
    if (enabled) {
      const res = await enableLockdown(guild, { by, reason, raid: true });
      return interaction.editReply({ content: res.already ? '🚨 Server is already in lockdown; raid mode flagged.' : '🚨 Raid mode active — channels hidden, verification raised to Very High and new unverified joins are blocked from chatting.' });
    }
    const res = await disableLockdown(guild, { by, reason });
    return interaction.editReply({ content: res.changed ? '✅ Raid mode and lockdown lifted.' : '✅ Server is not in raid mode or lockdown.' });
  }
  if (sub === 'quarantine') {
    const user = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason')?.trim() || 'Manual quarantine by staff';
    const target = await guild.members.fetch(user.id).catch(() => null);
    if (!target) return interaction.editReply({ content: '❌ Member not found in this server.' });
    if (target.id === guild.ownerId) return interaction.editReply({ content: '❌ The server owner cannot be quarantined.' });
    if (target.id === interaction.user.id) return interaction.editReply({ content: '❌ You cannot quarantine yourself.' });
    const res = await neutralizeMember(guild, target, `KRYNEX Security quarantine: ${reason} (by ${by})`);
    const s = state(guild.id);
    s.quarantine.unshift({ userId: target.id, tag: target.user.tag, action: res.action, by, reason, at: new Date().toISOString() });
    if (s.quarantine.length > 50) s.quarantine.length = 50;
    store.flush();
    await publishThreat(guild, { type: 'Manual quarantine', detail: `**${target.user.tag}** was quarantined by **${by}** — ${reason}`, actorId: target.id, actorTag: target.user.tag, action: res.action });
    return interaction.editReply({ content: res.ok ? `⛔ **${target.user.tag}** quarantined — ${res.action}.` : `⚠️ Could not fully quarantine **${target.user.tag}** — ${res.action}.` });
  }
  if (sub === 'repair') {
    try {
      const res = await runSetup(guild, { inviteBots: false, appliedBy: { id: interaction.user.id, tag: by } });
      const s = state(guild.id);
      s.stats.repairs = (s.stats.repairs || 0) + 1;
      s.events.unshift({ at: new Date().toISOString(), type: 'manual-repair', detail: `Setup re-applied by ${by}`, action: `created ${res.result.channelsCreated?.length || 0} channels, ${res.result.rolesCreated?.length || 0} roles` });
      store.flush();
      return interaction.editReply({ content: `🧰 Repair complete — ${res.result.rolesCreated?.length || 0} role(s) and ${res.result.channelsCreated?.length || 0} channel(s) recreated, overwrites aligned, panels refreshed.` });
    } catch (e) {
      return interaction.editReply({ content: `❌ Repair failed: ${errText(e)}` });
    }
  }
}

/**
 * Attach security listeners and the /security command handler. Idempotent per
 * client (index.js calls it once; tests can call it against a mock client).
 */
export function attachSecurity(client) {
  if (!client || attached.has(client)) return;
  attached.add(client);

  if (typeof client.on === 'function') {
    client.on(Events.GuildAuditLogEntryCreate, entry => {
      handleAudit(client, entry).catch(e => log.warn('audit handler failed:', errText(e)));
    });
    client.on(Events.AutoModerationActionExecution, execution => {
      handleAutoModExecution(execution, client).catch(e => log.warn('automod handler failed:', errText(e)));
    });
    client.on(Events.MessageCreate, message => {
      handleSpamMessage(client, message).catch(e => log.warn('spam handler failed:', errText(e)));
    });
    client.on(Events.GuildMemberAdd, member => {
      handleMemberAdd(client, member).catch(e => log.warn('member-add handler failed:', errText(e)));
    });
    client.on(Events.InteractionCreate, async interaction => {
      try {
        if (interaction.isChatInputCommand?.() && interaction.commandName === 'security') {
          await handleSecurityCommand(interaction, client);
          return;
        }
        if (!interaction.isButton?.()) return;
        const id = interaction.customId || '';
        if (!id.startsWith('krynex:security:')) return;
        const guild = interaction.guild;
        if (!guild) return interaction.reply({ content: 'Use this inside the server.', flags: MessageFlags.Ephemeral });
        const allowed = (interaction.memberPermissions && interaction.memberPermissions.has(PF.ManageGuild))
          || (interaction.member?.permissions && interaction.member.permissions.has(PF.ManageGuild));
        if (!allowed) return interaction.reply({ content: '🛡️ Staff with **Manage Server** only.', flags: MessageFlags.Ephemeral });
        if (id === 'krynex:security:status') {
          return interaction.reply({ embeds: [await buildStatusEmbed(guild, client)], flags: MessageFlags.Ephemeral });
        }
        if (id === 'krynex:security:unlock') {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const res = await disableLockdown(guild, { by: interaction.user.tag, reason: 'Lift Lockdown button' });
          return interaction.editReply({ content: res.changed ? `🔓 Lockdown lifted — ${res.restored} overwrite(s) restored.` : '✅ Server is not in lockdown.' });
        }
        if (id === 'krynex:security:lock') {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const res = await enableLockdown(guild, { by: interaction.user.tag, reason: 'Lockdown button', raid: false });
          return interaction.editReply({ content: res.changed ? '🔒 Lockdown active.' : '🔒 Server is already locked down.' });
        }
      } catch (e) {
        log.error('security interaction failed:', e);
        try {
          const payload = { content: `Security command failed: ${errText(e)}`, flags: MessageFlags.Ephemeral };
          if (interaction.deferred || interaction.replied) await interaction.editReply({ content: payload.content });
          else await interaction.reply(payload);
        } catch { /* ignore */ }
      }
    });
    // Periodic cleanup of stale rate-limit buckets (unref'd so tests exit).
    if (!client.__krynexSecurityTimer) {
      const t = setInterval(() => {
        const now = Date.now();
        for (const [k, v] of messageRates) if (!v.some(ts => now - ts < 180000)) messageRates.delete(k);
        for (const [k, ts] of spamCooldown) if (ts < now) spamCooldown.delete(k);
        if (++counterTicks % 20 === 0) windowCounter.hit('__tick__', now, 1);
      }, 60000);
      if (typeof t.unref === 'function') t.unref();
      client.__krynexSecurityTimer = t;
    }
  }
}

export const SECURITY_BUTTONS = ['krynex:security:lock', 'krynex:security:unlock', 'krynex:security:status'];

export { state as securityState, handleAudit as __handleAudit, handleSpamMessage as __handleSpamMessage };
