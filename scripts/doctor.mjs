/**
 * Pre-flight check for the three bots. Verifies Node, .env, tokens, live
 * manifest, Roblox API and saved setup channel IDs without logging in.
 * Usage: npm run doctor
 */
import fs from 'node:fs';
import path from 'node:path';
import { BOTS_ROOT, dataPath, env, envInt, loadEnv } from '../shared/env.js';
import { tokenLooksValid } from '../shared/deploy.js';
import { compareVersions, loaderUrl, looksLikeManifest, manifestUrl, siteUrl } from '../shared/manifest.js';
import { fetchJson } from '../shared/http.js';
import { fetchRobloxVersion } from '../roblox-bot/core.js';
import { loadSetupResult, resolveChannel } from '../shared/setupResult.js';
import { verifyManifestSignature } from '../shared/verify.js';

loadEnv();
const lines = [];
const ok = (label, text) => lines.push(`  [OK]   ${label}: ${text}`);
const warn = (label, text) => lines.push(`  [WARN] ${label}: ${text}`);
const bad = (label, text) => lines.push(`  [FAIL] ${label}: ${text}`);

lines.push('KRYNEX Discord bots — doctor');
lines.push(`Node ${process.version} · bots root: ${BOTS_ROOT}`);
if (Number(process.versions.node.split('.')[0]) < 18) bad('Node', 'Node.js 18+ is required');

const envFile = path.join(BOTS_ROOT, '.env');
if (fs.existsSync(envFile)) ok('.env', 'found'); else warn('.env', 'not found — copy .env.example to .env');

const tokens = [
  ['Setup bot', 'DISCORD_SETUP_BOT_TOKEN', 'DISCORD_SETUP_CLIENT_ID'],
  ['Update Feed bot', 'DISCORD_UPDATE_BOT_TOKEN', 'DISCORD_UPDATE_CLIENT_ID'],
  ['Roblox Watch bot', 'DISCORD_ROBLOX_BOT_TOKEN', 'DISCORD_ROBLOX_CLIENT_ID']
];
for (const [label, tokenKey, clientKey] of tokens) {
  const token = env(tokenKey);
  if (!token || !tokenLooksValid(token) || token.startsWith('PASTE_')) bad(label, `${tokenKey} missing or placeholder`);
  else ok(label, `${tokenKey} set (${token.length} chars)`);
  const cid = env(clientKey) || env('DISCORD_CLIENT_ID');
  if (cid && /^\d{15,25}$/.test(cid)) ok(label, `client id ${cid}`);
  else warn(label, `${clientKey} not set (the bot can still read its own id after login)`);
}
if (env('DISCORD_GUILD_ID')) {
  if (/^\d{15,25}$/.test(env('DISCORD_GUILD_ID'))) ok('Guild', env('DISCORD_GUILD_ID'));
  else bad('Guild', 'DISCORD_GUILD_ID is not a snowflake');
} else warn('Guild', 'DISCORD_GUILD_ID empty — slash commands will register globally');

// KRYNEX release feed
try {
  const base = manifestUrl();
  const man = await fetchJson(base + (base.includes('?') ? '&' : '?') + 't=' + Date.now());
  if (!looksLikeManifest(man)) bad('Manifest', 'response is not a signed KRYNEX manifest');
  else if (!verifyManifestSignature(man)) bad('Manifest', 'RSA signature verification against the bundled KRYNEX public key FAILED');
  else ok('Manifest', `KRYNEX ${man.version} · ${man.notes?.length || 0} notes · sha256 ${String(man.sha256).slice(0, 12)}… · signature valid · site ${siteUrl()}`);
  const upd = await fetchJson(siteUrl() + 'updates.json?t=' + Date.now());
  if (upd && upd.version && compareVersions(upd.version, man.version) === 0) ok('Feed', `updates.json matches manifest (${upd.version})`);
  else warn('Feed', `updates.json says ${upd && upd.version}, manifest says ${man.version}`);
} catch (e) {
  bad('Manifest', e && e.message ? e.message : String(e));
}

// Roblox API
try {
  const info = await fetchRobloxVersion();
  ok('Roblox API', `WindowsPlayer ${info.version} · ${info.upload || 'no deployment'} · via ${info.source}`);
} catch (e) {
  bad('Roblox API', e && e.message ? e.message : String(e));
}

// Setup hand-off
const setup = loadSetupResult();
if (setup) {
  ok('Setup result', `guild ${setup.guildId} · ${Object.keys(setup.channels || {}).length} channels saved · updated ${setup.updatedAt || setup.appliedAt || '—'}`);
  for (const [label, envName, key] of [['Update channel', 'DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates'], ['Roblox channel', 'DISCORD_ROBLOX_CHANNEL_ID', 'robloxUpdates']]) {
    const ch = resolveChannel(envName, key, envName.replace('CHANNEL', 'ROLE'), key === 'krynexUpdates' ? 'Updates' : 'Roblox');
    if (ch) ok(label, `<#${ch.id}> via ${ch.source}${ch.roleId ? ` · ping role ${ch.roleId}` : ''}`);
    else warn(label, 'not configured — run /setup or set the env variable');
  }
} else {
  warn('Setup result', 'no data/setup-result.json yet — run /setup with the Setup bot, or set the channel env variables');
}
const dataDir = dataPath('.');
const files = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
ok('Data dir', `${dataDir} · ${files.length ? files.join(', ') : 'empty'}`);
lines.push(`Poll intervals: updates ${envInt('UPDATE_POLL_INTERVAL_SECONDS', 120)}s · Roblox ${envInt('ROBLOX_POLL_INTERVAL_SECONDS', 120)}s`);
lines.push(`Loader link used in posts: ${loaderUrl()}`);

console.log(lines.join('\n'));
const failed = lines.some(l => l.startsWith('  [FAIL]'));
process.exit(failed ? 1 : 0);
