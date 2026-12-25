import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { fetchJson } from '../shared/http.js';
import { compareVersions, loaderUrl, looksLikeManifest, manifestUrl, shortVersion, siteUrl, versionLabel } from '../shared/manifest.js';
import { verifyManifestSignature } from '../shared/verify.js';

export const EMBED_COLOR = 0x8b5cf6;

export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

export function fmtDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function buildUpdateEmbed(man, opts = {}) {
  const site = opts.site || siteUrl();
  const notes = (Array.isArray(man.notes) ? man.notes : []).map(n => String(n || '').trim()).filter(Boolean);
  const changelog = (notes.length ? notes : ['Signed maintenance release with fixes and performance improvements.'])
    .map(n => `• ${n}`).join('\n');
  const label = versionLabel(man.version);
  const embed = new EmbedBuilder()
    .setColor(EMBED_COLOR)
    .setTitle(`KRYNEX ${label} is live`)
    .setURL(site)
    .setDescription(
      `A new signed **KRYNEX** build was published — version **${label}** is ready.\n` +
      `**Already have KRYNEX?** Simply restart the executor and install the update directly inside the app — no re-download needed.\n` +
      `New here or prefer a fresh install? [Open the KRYNEX website](${site}) · [Download KRYNEX Loader](${opts.loader || loaderUrl()})`
    )
    .addFields(
      { name: 'Version', value: `\`${label}\`${shortVersion(man.version) ? ` · v${shortVersion(man.version)}` : ''}`, inline: true },
      { name: 'Published', value: fmtDate(man.publishedAt) || 'Just now', inline: true },
      { name: 'Package size', value: fmtSize(man.size), inline: true },
      { name: "What's new", value: changelog.slice(0, 1024), inline: false },
      { name: 'Released package', value: `[${String(man.url).split('/').pop().split('?')[0] || 'download'}](${man.url})`, inline: true },
      { name: 'SHA-256', value: `\`${String(man.sha256 || '').slice(0, 22)}…\``, inline: true }
    )
    .setFooter({ text: 'KRYNEX Publisher · RSA-3072 signed manifest · SHA-256 verified' });

  if (opts.thumbnail) embed.setThumbnail(opts.thumbnail);
  const ts = new Date(man.publishedAt || Date.now());
  if (!Number.isNaN(ts.getTime())) embed.setTimestamp(ts);
  return embed;
}

export function buildUpdateButtons(opts = {}) {
  const site = opts.site || siteUrl();
  const loader = opts.loader || loaderUrl();
  try {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Open website').setStyle(ButtonStyle.Link).setURL(site),
      new ButtonBuilder().setLabel('Download Loader').setStyle(ButtonStyle.Link).setURL(loader)
    );
  } catch {
    return null;
  }
}

export async function fetchManifest() {
  const base = manifestUrl();
  const url = base + (base.includes('?') ? '&' : '?') + 't=' + Date.now();
  const man = await fetchJson(url, { timeoutMs: 15000, headers: { 'cache-control': 'no-cache' } });
  if (!looksLikeManifest(man)) throw new Error('manifest.json is incomplete or unsigned');
  if (!verifyManifestSignature(man)) throw new Error('manifest.json failed RSA signature verification — refusing to announce an untrusted release');
  return man;
}

/**
 * Checks once and announces the new release when needed.
 * Returns { status: 'announced' | 'current' | 'no-channel' | 'skipped', version, messageId? }.
 * Throws on network / manifest / send failures so the caller can back off.
 */
export async function checkAndAnnounce({ client, store, log, resolveChannel, force = false, ping = true, announceOnStart = true, manual = false }) {
  const man = await fetchManifest();
  const version = String(man.version);
  store.set('lastCheckAt', new Date().toISOString());
  store.set('lastError', '');

  const announced = store.get('announcedVersions', {}) || {};
  const last = store.get('lastAnnouncedVersion', '');
  const known = !force && announced[version];
  const isNewer = !last || compareVersions(version, last) > 0;
  if (!force && announced[version] && !isNewer) {
    return { status: 'current', version, manifest: man };
  }
  // First run ever: optionally treat the newest release as the baseline and
  // post it once so the channel is not empty. Set KRYNEX_ANNOUNCE_ON_START=0
  // to silently baseline instead.
  const firstRun = !last && !Object.keys(announced).length;
  if (firstRun && !force && !announceOnStart) {
    store.set('lastAnnouncedVersion', version);
    return { status: 'skipped', version, manifest: man };
  }
  if (!firstRun && !force && last && compareVersions(version, last) < 0) {
    // Manifest rolled back (e.g. staging preview). Do not announce older builds.
    return { status: 'current', version, manifest: man };
  }

  const target = await resolveChannel();
  if (!target) {
    const warned = store.get('lastNoChannelWarn');
    if (!warned) log.warn('no update channel configured — set DISCORD_UPDATE_CHANNEL_ID or run /setup in the server');
    store.set('lastNoChannelWarn', true);
    return { status: 'no-channel', version, manifest: man };
  }
  store.set('lastNoChannelWarn', false);

  let channel = null;
  try {
    channel = await client.channels.fetch(target.id);
  } catch (e) {
    log.warn(`could not fetch channel ${target.id}: ${e && e.message ? e.message : e}`);
  }
  if (!channel || typeof channel.send !== 'function') {
    log.warn(`configured update channel ${target.id} is missing or not text-based`);
    return { status: 'no-channel', version, manifest: man };
  }
  if (channel.guildId && target.guildId && channel.guildId !== target.guildId) {
    log.warn(`configured update channel ${target.id} belongs to a different guild`);
    return { status: 'no-channel', version, manifest: man };
  }

  const mentionRole = ping && target.roleId && /^\d{15,25}$/.test(String(target.roleId)) ? String(target.roleId) : '';
  const payload = {
    content: mentionRole ? `<@&${mentionRole}> — a new KRYNEX release is available.` : '',
    embeds: [buildUpdateEmbed(man, { site: siteUrl(), loader: loaderUrl() })],
    allowedMentions: mentionRole ? { parse: [], roles: [mentionRole] } : { parse: [] }
  };
  const row = buildUpdateButtons();
  if (row) payload.components = [row];

  const sent = await channel.send(payload);
  const next = {
    ...announced,
    [version]: { channelId: channel.id, messageId: sent.id, at: new Date().toISOString(), manual: !!manual }
  };
  // Keep state compact: remember only the newest 25 versions.
  const keys = Object.keys(next).sort((a, b) => compareVersions(a, b));
  while (keys.length > 25) delete next[keys.shift()];
  store.set('announcedVersions', next);
  store.set('lastAnnouncedVersion', version);
  store.set('lastChannelId', channel.id);
  log.info(`announced KRYNEX ${version} in #${channel.name || channel.id} (${sent.id})`);
  return { status: 'announced', version, messageId: sent.id, channelId: channel.id, manifest: man };
}
