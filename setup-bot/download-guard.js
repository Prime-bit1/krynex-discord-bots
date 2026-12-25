/**
 * KRYNEX download guard.
 *
 * The Discord server is not a download mirror: the loader and releases are
 * only reachable through the website (which guards the actual download).
 * Any member uploading an executable, archive or KRYNEX-named build gets the
 * attachment message removed and the incident logged for staff.
 *
 * Requires the Message Content intent to be enabled on the bot.
 */
import { EmbedBuilder, Events, PermissionFlagsBits } from 'discord.js';
import { dataPath, envBool, makeLogger } from '../shared/env.js';
import { JsonStore } from '../shared/state.js';
import { loadSetupResult } from '../shared/setupResult.js';

const log = makeLogger('download-guard');

export const BLOCKED_EXTENSIONS = /\.(exe|msi|msix|appx|bat|cmd|com|scr|ps1|vbs|vbe|jse|wsf|wsh|jar|dll|so|dylib|zip|rar|7z|tar|gz|tgz|xz|bz2|iso|img|dmg|pkg|apk|xapk|apks|ipa|bin|dat|rbxl|rbxlx|rbxm|rbxmx|tps)$/i;
export const BLOCKED_NAME_HINT = /krynex|loader|executor|exploit|injector|bypass|cheat|keyauth|luarmor|fluxus|delta|xeno|solara|wave|synapse|script-ware|krnl|electron|celery/i;
export const BLOCKED_MIME = /(?:application\/(?:x-msdownload|x-msdos-program|x-executable|x-msi|x-ms-installer|x-7z-compressed|x-rar-compressed|x-zip-compressed|x-tar|x-gzip|x-bzip|x-bzip2|x-xz|x-apple-diskimage|x-android-package|java-archive|vnd\.android\.package-archive|octet-stream)|application\/x-zip-compressed)/i;

const incidents = new JsonStore(dataPath('download-guard.json'), { flagged: 0, recent: [] });
if (!Array.isArray(incidents.data.recent)) incidents.data.recent = [];
if (typeof incidents.data.flagged !== 'number') incidents.data.flagged = 0;

/** Pure predicate so the rule can be tested without Discord. */
export function isBlockedAttachment(attachment) {
  if (!attachment) return false;
  const name = String(attachment.name || '');
  const type = String(attachment.contentType || attachment.content_type || '');
  if (BLOCKED_EXTENSIONS.test(name)) return true;
  if (BLOCKED_MIME.test(type)) return true;
  if (name && BLOCKED_NAME_HINT.test(name) && (BLOCKED_MIME.test(type) || /\.(lua|txt|json|zip|exe|dll)$/i.test(name) || /^(application|binary)\//i.test(type))) return true;
  return false;
}

export function blockedAttachments(message) {
  if (!message?.attachments?.size) return [];
  return [...message.attachments.values()].filter(isBlockedAttachment);
}

async function resolveLogChannel(guild) {
  const channels = loadSetupResult()?.channels || {};
  for (const key of ['ticketLogs', 'modLogs']) {
    const id = channels[key];
    if (!id) continue;
    const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
    if (ch && typeof ch.send === 'function') return ch;
  }
  return null;
}

async function logBlocked(message, files) {
  try {
    const ch = await resolveLogChannel(message.guild);
    if (!ch) return;
    const embed = new EmbedBuilder()
      .setColor(0xf87171)
      .setTitle('🚫 Direct download blocked')
      .setDescription(`**${message.author.tag}** (<@${message.author.id}>) posted a blocked file in <#${message.channelId}>. The message was deleted — downloads are only allowed through the website.`)
      .addFields(
        { name: 'Files', value: files.map(f => `\`${String(f.name || 'file').slice(0, 120)}\``).join(', ').slice(0, 1024), inline: false },
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        { name: 'Message ID', value: `\`${message.id}\``, inline: true }
      )
      .setTimestamp();
    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (e) {
    log.warn('could not log blocked download:', e?.message || e);
  }
}

/**
 * Attach the download guard to the main client. Safe to call alongside the
 * other feature attachments; unrelated messages are ignored.
 */
export function attachDownloadGuard(client) {
  if (!envBool('KRYNEX_BLOCK_DOWNLOAD_FILES', true)) return;
  client.on(Events.MessageCreate, async message => {
    try {
      if (!message.guild || message.author?.bot) return;
      const files = blockedAttachments(message);
      if (!files.length) return;
      const me = message.guild.members.me;
      if (!me?.permissions?.has(PermissionFlagsBits.ManageMessages)) {
        log.warn(`missing Manage Messages in ${message.guild.name} — cannot delete blocked uploads`);
        return;
      }
      await message.delete().catch(e => log.warn('blocked attachment delete failed:', e?.message || e));

      incidents.data.flagged += 1;
      const recent = incidents.data.recent;
      recent.unshift({
        at: new Date().toISOString(),
        guildId: message.guild.id,
        channelId: message.channelId,
        messageId: message.id,
        userId: message.author.id,
        userTag: message.author.tag,
        files: files.map(f => String(f.name || 'file').slice(0, 160))
      });
      if (recent.length > 200) recent.length = 200;
      incidents.flush();

      await logBlocked(message, files);
      if (typeof message.channel?.send === 'function' && message.channel.id !== (loadSetupResult()?.channels?.ticketLogs || '')) {
        const notice = await message.channel.send({
          content: `<@${message.author.id}> — direct downloads are not allowed on Discord. Use the KRYNEX website instead.`,
          allowedMentions: { parse: [] }
        }).catch(() => null);
        if (notice) setTimeout(() => notice.delete().catch(() => {}), 8000)?.unref?.();
      }
    } catch (e) {
      log.warn('download guard failed:', e?.message || e);
    }
  });
}

export function downloadGuardStats() {
  return { flagged: incidents.data.flagged || 0, recent: incidents.data.recent?.length || 0 };
}
