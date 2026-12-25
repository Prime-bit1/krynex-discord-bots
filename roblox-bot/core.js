import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { fetchJson } from '../shared/http.js';
import { compareVersions } from '../shared/manifest.js';
import { siteUrl } from '../shared/manifest.js';

export const ROBLOX_COLOR = 0x34d399;

export const DEFAULT_ENDPOINTS = [
  'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer',
  'https://clientsettings.roblox.com/v2/client-version/WindowsPlayer/channel/LIVE',
  'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer/channel/LIVE'
];

export function endpoints() {
  const custom = String(process.env.ROBLOX_VERSION_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
  return custom.length ? custom : DEFAULT_ENDPOINTS;
}

export function validInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const version = String(raw.version || '').trim();
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) return null;
  const upload = String(raw.clientVersionUpload || raw.VersionGuid || '').trim();
  const guid = String(raw.clientVersionUpload || raw.VersionGuid || raw.versionGuid || '').trim();
  return {
    version,
    upload: upload || '',
    bootstrapper: String(raw.bootstrapperVersion || '').trim(),
    guid: (raw.VersionGuid || '').trim()
  };
}

/** Fetches the current Roblox WindowsPlayer LIVE version, trying endpoints in order. */
export async function fetchRobloxVersion() {
  const list = endpoints();
  const errors = [];
  for (const url of list) {
    try {
      const raw = await fetchJson(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), {
        timeoutMs: 15000,
        headers: { 'cache-control': 'no-cache' }
      });
      const info = validInfo(raw);
      if (info) return { ...info, source: url, checkedAt: new Date().toISOString() };
      errors.push(`${url}: unexpected response`);
    } catch (e) {
      errors.push(`${url}: ${e && e.message ? e.message : e}`);
    }
  }
  throw new Error('All Roblox version endpoints failed — ' + errors.join(' | '));
}

export function buildRobloxEmbed(info, opts = {}) {
  const upload = info.upload || '';
  const deployUrl = upload && /^version-[0-9a-f]+$/i.test(upload)
    ? `https://setup.rbxcdn.com/${upload}`
    : 'https://www.roblox.com/download';
  const embed = new EmbedBuilder()
    .setColor(ROBLOX_COLOR)
    .setTitle('Roblox released a new update')
    .setURL('https://create.roblox.com/docs/release-notes')
    .setDescription(
      'A new **Roblox WindowsPlayer** client build is live. Restart Roblox to pick it up — the next launch will update automatically.'
    )
    .addFields(
      { name: 'Client version', value: `\`${info.version}\``, inline: true },
      { name: 'Deployment', value: info.upload ? `\`${info.upload}\`` : '`—`', inline: true },
      { name: 'Platform', value: 'WindowsPlayer · LIVE', inline: true },
      { name: 'Detected', value: opts.detectedAt ? `<t:${Math.floor(new Date(opts.detectedAt).getTime() / 1000)}:R>` : 'Just now', inline: true },
      { name: 'Official links', value: `[Roblox release notes](https://create.roblox.com/docs/release-notes) · [Download Roblox](https://www.roblox.com/download) · [Roblox status](https://status.roblox.com/)`, inline: false }
    )
    .setFooter({ text: 'Roblox Watch · checks the public Roblox client-version API' });
  if (info.source) {
    try { embed.setTimestamp(new Date(opts.detectedAt || Date.now())); } catch { /* ignore */ }
  }
  if (deployUrl) embed.addFields({ name: 'Deployment link', value: `[${upload || 'Roblox download'}](${deployUrl})`, inline: true });
  return embed;
}

export function buildRobloxButtons() {
  try {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Roblox release notes').setStyle(ButtonStyle.Link).setURL('https://create.roblox.com/docs/release-notes'),
      new ButtonBuilder().setLabel('Download Roblox').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/download'),
      new ButtonBuilder().setLabel('KRYNEX website').setStyle(ButtonStyle.Link).setURL(siteUrl())
    );
  } catch {
    return null;
  }
}

/**
 * Polls Roblox once and posts when the WindowsPlayer LIVE version changed.
 * Returns { status: 'announced' | 'current' | 'no-channel' | 'skipped', version }.
 */
export async function checkAndAnnounceRoblox({ client, store, log, resolveChannel, force = false, ping = true, announceOnStart = true, manual = false }) {
  const info = await fetchRobloxVersion();
  store.set('lastCheckAt', new Date().toISOString());
  store.set('lastError', '');

  const version = info.version;
  const announced = store.get('announcedVersions', {}) || {};
  const last = String(store.get('lastVersion', '') || '');
  const firstRun = !last && !Object.keys(announced).length;

  if (!force) {
    if (firstRun && !announceOnStart) {
      store.set('lastVersion', version);
      store.set('lastUpload', info.upload);
      return { status: 'skipped', version, info };
    }
    if (!firstRun) {
      if (version === last) return { status: 'current', version, info };
      if (compareVersions(version, last) < 0) return { status: 'current', version, info };
      if (announced[version]) {
        store.set('lastVersion', version);
        return { status: 'current', version, info };
      }
    }
  }

  const target = await resolveChannel();
  if (!target) {
    if (!store.get('lastNoChannelWarn')) {
      log.warn('no Roblox updates channel configured — set DISCORD_ROBLOX_CHANNEL_ID or run /setup in the server');
      store.set('lastNoChannelWarn', true);
    }
    return { status: 'no-channel', version, info };
  }
  store.set('lastNoChannelWarn', false);

  let channel = null;
  try { channel = await client.channels.fetch(target.id); }
  catch (e) { log.warn(`could not fetch Roblox channel ${target.id}: ${e && e.message ? e.message : e}`); }
  if (!channel || typeof channel.send !== 'function') {
    log.warn(`configured Roblox channel ${target.id} is missing or not text-based`);
    return { status: 'no-channel', version, info };
  }

  const mentionRole = ping && target.roleId && /^\d{15,25}$/.test(String(target.roleId)) ? String(target.roleId) : '';
  const payload = {
    content: mentionRole ? `<@&${mentionRole}> — Roblox just released a new update.` : '',
    embeds: [buildRobloxEmbed(info, { detectedAt: new Date().toISOString() })],
    allowedMentions: mentionRole ? { parse: [], roles: [mentionRole] } : { parse: [] }
  };
  const row = buildRobloxButtons();
  if (row) payload.components = [row];

  const sent = await channel.send(payload);
  const prevVersion = last;
  const next = {
    ...announced,
    [version]: { channelId: channel.id, messageId: sent.id, upload: info.upload, at: new Date().toISOString(), manual: !!manual }
  };
  const keys = Object.keys(next).sort(compareVersions);
  while (keys.length > 30) delete next[keys.shift()];
  store.set('announcedVersions', next);
  store.set('lastVersion', version);
  store.set('lastUpload', info.upload);
  store.set('lastChannelId', channel.id);
  store.set('previousVersion', prevVersion);
  log.info(`announced Roblox ${version} (${info.upload || 'no deployment'}) in #${channel.name || channel.id} (${sent.id})`);
  return { status: 'announced', version, info, messageId: sent.id, channelId: channel.id, previousVersion: prevVersion };
}
