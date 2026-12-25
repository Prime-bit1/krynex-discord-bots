import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krynex-roblox-test-'));
process.env.KRYNEX_BOT_DATA_DIR = tempDir;
process.env.ROBLOX_VERSION_URLS = 'https://rbx.test/v1,https://rbx.test/v2';

const { JsonStore } = await import('../shared/state.js');
const { fetchRobloxVersion, validInfo, buildRobloxEmbed, checkAndAnnounceRoblox } = await import('../roblox-bot/core.js');

const realFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function jsonResponse(obj, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(obj) };
}

const log = { info() {}, warn() {}, error() {}, debug() {} };
const V1 = { version: '0.751.0.7511602', clientVersionUpload: 'version-c1f9d027352b4852', bootstrapperVersion: '' };
const V2 = { version: '0.752.0.7522001', clientVersionUpload: 'version-abc123', bootstrapperVersion: '' };

class FakeChannel {
  constructor(id = '666666666666666666') {
    this.id = id;
    this.guildId = '777777777777777777';
    this.name = 'roblox-updates';
    this.sent = [];
  }
  async send(payload) {
    this.sent.push(payload);
    return { id: 'rm-' + this.sent.length };
  }
}

test('validInfo accepts real API shape and rejects junk', () => {
  assert.deepEqual(validInfo(V1), { version: V1.version, upload: V1.clientVersionUpload, bootstrapper: '', guid: '' });
  assert.equal(validInfo({ version: '0.1.2' }).version, '0.1.2');
  assert.equal(validInfo({ version: 'latest' }), null);
  assert.equal(validInfo(null), null);
});

test('fetchRobloxVersion uses first working endpoint and falls back', async () => {
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).startsWith('https://rbx.test/v1')) return jsonResponse({ error: 'down' }, 503);
    if (String(url).startsWith('https://rbx.test/v2')) return jsonResponse(V1);
    return jsonResponse({}, 404);
  };
  const info = await fetchRobloxVersion();
  assert.equal(info.version, V1.version);
  assert.equal(info.source, 'https://rbx.test/v2');
  assert.equal(calls.length, 2);

  globalThis.fetch = async () => jsonResponse({ error: 'no' }, 500);
  await assert.rejects(() => fetchRobloxVersion(), /All Roblox version endpoints failed/);
});

test('Roblox embed + buttons carry version, deployment and official links', () => {
  const embed = buildRobloxEmbed({ ...V1, upload: V1.clientVersionUpload, source: 'https://rbx.test/v2' }, { detectedAt: new Date().toISOString() }).toJSON();
  assert.equal(embed.title, 'Roblox released a new update');
  assert.equal(embed.fields.find(f => f.name === 'Client version').value, '`' + V1.version + '`');
  assert.equal(embed.fields.find(f => f.name === 'Deployment').value, '`' + V1.clientVersionUpload + '`');
  assert.equal(embed.fields.some(f => f.name === 'Deployment link' && f.value.includes('setup.rbxcdn.com/version-c1f9d027352b4852')), true);
});

test('Roblox watcher baselines, detects changes and dedupes', async () => {
  let current = 'v1';
  globalThis.fetch = async url => {
    if (String(url).startsWith('https://rbx.test/v1') || String(url).startsWith('https://rbx.test/v2')) {
      return jsonResponse(current === 'v1' ? V1 : V2);
    }
    return jsonResponse({}, 404);
  };
  const channel = new FakeChannel();
  const client = { channels: { async fetch(id) { return String(id) === channel.id ? channel : null; } } };
  const resolveChannel = async () => ({ id: channel.id, guildId: channel.guildId, roleId: '999999999999999999', source: 'test' });
  const store = new JsonStore(path.join(tempDir, 'roblox-state.json'), {
    lastVersion: '', lastUpload: '', previousVersion: '', announcedVersions: {}
  });

  const baseline = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, announceOnStart: false });
  assert.equal(baseline.status, 'skipped');
  assert.equal(store.get('lastVersion'), V1.version);
  assert.equal(channel.sent.length, 0);

  const same = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, announceOnStart: true });
  assert.equal(same.status, 'current');
  assert.equal(channel.sent.length, 0);

  current = 'v2';
  const announced = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, announceOnStart: true });
  assert.equal(announced.status, 'announced');
  assert.equal(announced.version, V2.version);
  assert.equal(announced.previousVersion, V1.version);
  assert.equal(channel.sent.length, 1);
  const payload = channel.sent[0];
  assert.match(payload.content, /<@&999999999999999999>/);
  assert.equal(payload.embeds[0].toJSON().fields.find(f => f.name === 'Client version').value, '`' + V2.version + '`');
  assert.equal(payload.components[0].toJSON().components.some(c => c.label === 'Roblox release notes'), true);
  assert.equal(payload.components[0].toJSON().components.some(c => c.label === 'KRYNEX website'), true);

  const again = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, announceOnStart: true });
  assert.equal(again.status, 'current');
  assert.equal(channel.sent.length, 1);

  const forced = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, force: true, ping: false, manual: true });
  assert.equal(forced.status, 'announced');
  assert.equal(channel.sent.length, 2);
  assert.equal(channel.sent[1].content, '');

  const noChannel = await checkAndAnnounceRoblox({ client, store, log, resolveChannel: async () => null, force: true });
  assert.equal(noChannel.status, 'no-channel');

  // An older version must never be announced as an update.
  current = 'v1';
  const older = await checkAndAnnounceRoblox({ client, store, log, resolveChannel, announceOnStart: true });
  assert.equal(older.status, 'current');
  assert.equal(channel.sent.length, 2);
});
