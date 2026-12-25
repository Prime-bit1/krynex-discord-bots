/**
 * Runs the full KRYNEX server setup against a guild and saves the hand-off
 * file used by the Update Feed and Roblox Watch bots. Shared by `/setup` and
 * the optional `npm run apply-setup` CLI so both follow the exact same path.
 */
import { buildPlan } from './plan.js';
import { applyPlan } from './apply.js';
import { applyProtection, hardenGuild, postPanels } from './automation.js';
import { saveSetupResult } from '../shared/setupResult.js';

/**
 * @param {import('discord.js').Guild} guild
 * @param {{
 *   botClientIds?: { updateFeed?: string, robloxWatch?: string },
 *   inviteBots?: boolean,
 *   appliedBy?: { id: string, tag: string },
 *   onProgress?: (info: {text: string, done: number, total: number}) => void
 * }} [opts]
 */
export async function runSetup(guild, { botClientIds = {}, inviteBots = true, appliedBy = null, onProgress } = {}) {
  const plan = buildPlan({ inviteBots, botClientIds });
  const ids = [botClientIds.updateFeed, botClientIds.robloxWatch].filter(Boolean);
  const result = await applyPlan(guild, plan, { botIds: ids, onProgress });
  const protection = await applyProtection(guild, plan, result);
  const hardening = await hardenGuild(guild);
  const posted = await postPanels(guild, plan, result);
  result.panels = posted.panels;
  result.panelErrors = posted.errors;

  let invite = null;
  try {
    const inviteChannelId = result.channelIds.verify || result.channelIds.rules || result.channelIds.welcome || result.channelIds.general;
    const inviteChannel = inviteChannelId
      ? (guild.channels.cache.get(inviteChannelId) || await guild.channels.fetch(inviteChannelId).catch(() => null))
      : null;
    if (inviteChannel) {
      invite = await guild.invites.create(inviteChannel.id, {
        maxAge: 0, maxUses: 0, unique: false, reason: 'KRYNEX community invite'
      });
    }
  } catch (e) {
    onProgress?.({ text: 'Could not create invite: ' + (e?.message || e), done: 0, total: 0 });
  }

  saveSetupResult({
    guildId: guild.id,
    guildName: guild.name,
    appliedAt: new Date().toISOString(),
    appliedBy: appliedBy ? { id: appliedBy.id, tag: appliedBy.tag } : null,
    inviteUrl: invite?.url || null,
    inviteChannelId: invite?.channelId || null,
    channels: { ...result.channelIds },
    roles: { ...result.roleIds },
    panels: { ...posted.panels },
    stats: {
      rolesCreated: result.rolesCreated.length,
      categoriesCreated: result.categoriesCreated.length,
      channelsCreated: result.channelsCreated.length,
      automodRules: protection.created.length + protection.updated.length,
      hardened: hardening.changed,
      hardeningNotes: hardening.notes || []
    }
  });

  return { plan, result, protection, hardening, posted, invite };
}
