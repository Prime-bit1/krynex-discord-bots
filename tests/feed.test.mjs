import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const botsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krynex-feed-test-'));
process.env.KRYNEX_BOT_DATA_DIR = tempDir;
process.env.KRYNEX_SITE_URL = 'https://krynex.test/';

const { JsonStore } = await import('../shared/state.js');
const { checkAndAnnounce, fetchManifest, buildUpdateEmbed, fmtSize } = await import('../update-bot/core.js');

const manifestText = fs.readFileSync(path.join(botsRoot, '..', 'site', 'manifest.json'), 'utf8');
let overrideText = null;
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/manifest.json')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(overrideText ?? manifestText);
  } else {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
process.env.KRYNEX_MANIFEST_URL = `http://127.0.0.1:${port}/manifest.json`;

test.after(() => {
  server.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const log = { info() {}, warn() {}, error() {}, debug() {} };
const manifest = JSON.parse(manifestText);

class FakeChannel {
  constructor(id = '555555555555555555') {
    this.id = id;
    this.guildId = '777777777777777777';
    this.name = 'krynex-updates';
    this.sent = [];
  }
  async send(payload) {
    this.sent.push(payload);
    return { id: 'msg-' + (this.sent.length) };
  }
}

function makeClient(channel) {
  return {
    channels: {
      async fetch(id) {
        if (channel && String(id) === String(channel.id)) return channel;
        return null;
      }
    }
  };
}

test('fetchManifest verifies the publisher signature and rejects tampering', async () => {
  overrideText = null;
  const man = await fetchManifest();
  assert.equal(man.version, manifest.version);

  const tampered = JSON.parse(manifestText);
  tampered.version = '9.9.9';
  overrideText = JSON.stringify(tampered);
  await assert.rejects(() => fetchManifest(), /signature verification/i);

  overrideText = '{"version":"2.0.0"}';
  await assert.rejects(() => fetchManifest(), /incomplete or unsigned/i);
  overrideText = null;
});

test('update feed announces once, dedupes, supports force and no-channel', async () => {
  const channel = new FakeChannel();
  const client = makeClient(channel);
  const store = new JsonStore(path.join(tempDir, 'feed-state.json'), { announcedVersions: {}, lastAnnouncedVersion: '' });
  const resolveChannel = async () => ({ id: channel.id, guildId: channel.guildId, roleId: '888888888888888888', source: 'test' });

  const first = await checkAndAnnounce({ client, store, log, resolveChannel });
  assert.equal(first.status, 'announced');
  assert.equal(first.version, manifest.version);
  assert.equal(channel.sent.length, 1);
  const payload = channel.sent[0];
  assert.match(payload.content, /<@&888888888888888888>/);
  assert.deepEqual(payload.allowedMentions.roles, ['888888888888888888']);
  assert.equal(payload.allowedMentions.parse.length, 0);
  assert.ok(payload.embeds && payload.embeds.length === 1);
  const embed = payload.embeds[0].toJSON();
  assert.match(embed.title, new RegExp(manifest.version.replace(/\./g, '\\.')));
  assert.equal(embed.url, 'https://krynex.test/');
  assert.equal(embed.description.includes('https://krynex.test/'), true);
  assert.equal(embed.description.includes('KrynexLoader.exe'), false);
  assert.equal(embed.description.includes('downloads/'), false);
  assert.equal(embed.description.includes('releases/'), false);
  assert.equal(JSON.stringify(embed).includes('downloads/KrynexLoader.exe'), false);
  assert.equal(JSON.stringify(embed).includes('https://krynex.test/downloads'), false);
  assert.equal(JSON.stringify(embed).includes('https://krynex.test/releases'), false);
  assert.equal(embed.fields.some(f => /https?:\/\//i.test(f.value)), false);
  assert.equal(embed.description.includes('V' + manifest.version.split('.')[0] + '.' + manifest.version.split('.')[1] + '.' + manifest.version.split('.')[2]), true);
  assert.match(embed.description, /restart the executor and install the update directly inside the app/i);
  assert.equal(embed.fields.some(f => f.name === "What's new" && f.value.includes('•')), true);
  const buttons = payload.components[0].toJSON().components;
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].label, 'Open KRYNEX website');
  assert.equal(buttons[0].url, 'https://krynex.test/');
  assert.equal(buttons.some(c => /Download Loader/i.test(c.label || '')), false);
  assert.equal(store.get('lastAnnouncedVersion'), manifest.version);
  assert.ok(store.get('announcedVersions')[manifest.version].messageId);

  const second = await checkAndAnnounce({ client, store, log, resolveChannel });
  assert.equal(second.status, 'current');
  assert.equal(channel.sent.length, 1, 'must not double-post the same version');

  const forced = await checkAndAnnounce({ client, store, log, resolveChannel, force: true, ping: false, manual: true });
  assert.equal(forced.status, 'announced');
  assert.equal(channel.sent.length, 2);
  assert.equal(channel.sent[1].content, '');

  const missing = await checkAndAnnounce({ client, store, log, resolveChannel: async () => null, force: true });
  assert.equal(missing.status, 'no-channel');

  const wrongGuild = await checkAndAnnounce({
    client, store, log, force: true,
    resolveChannel: async () => ({ id: channel.id, guildId: '999999999999999999', roleId: '', source: 'test' })
  });
  assert.equal(wrongGuild.status, 'no-channel');
});

test('fresh state with announce-on-start disabled only records a baseline', async () => {
  const channel = new FakeChannel();
  const client = makeClient(channel);
  const store = new JsonStore(path.join(tempDir, 'feed-state-baseline.json'), { announcedVersions: {}, lastAnnouncedVersion: '' });
  const res = await checkAndAnnounce({ client, store, log, resolveChannel: async () => null, announceOnStart: false });
  assert.equal(res.status, 'skipped');
  assert.equal(channel.sent.length, 0);
  assert.equal(store.get('lastAnnouncedVersion'), manifest.version);
});

test('embed builder + size formatter', () => {
  const embed = buildUpdateEmbed({ ...manifest, notes: [] }, { site: 'https://krynex.test/' }).toJSON();
  assert.equal(embed.fields.find(f => f.name === "What's new").value.includes('Signed maintenance release'), true);
  assert.equal(fmtSize(1024), '1 KB');
  assert.equal(fmtSize(5 * 1048576), '5.00 MB');
});
