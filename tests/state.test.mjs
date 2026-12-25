import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'krynex-state-test-'));
process.env.KRYNEX_BOT_DATA_DIR = tempDir;
for (const k of ['DISCORD_UPDATE_CHANNEL_ID', 'DISCORD_ROBLOX_CHANNEL_ID', 'DISCORD_UPDATES_ROLE_ID', 'DISCORD_ROBLOX_ROLE_ID', 'DISCORD_GUILD_ID']) {
  delete process.env[k];
}

const { JsonStore } = await import('../shared/state.js');
const { saveSetupResult, loadSetupResult, resolveChannel, setupResultFile } = await import('../shared/setupResult.js');

test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

test('JsonStore persists atomically and survives corrupt files', () => {
  const file = path.join(tempDir, 'store.json');
  const a = new JsonStore(file, { count: 0, nested: {} });
  a.set('count', 5);
  a.update('nested', n => ({ ...n, x: 1 }), {});
  a.flush();
  const b = new JsonStore(file, { count: 0, nested: {} });
  assert.equal(b.get('count'), 5);
  assert.deepEqual(b.get('nested'), { x: 1 });
  assert.equal(b.get('missing', 'fallback'), 'fallback');

  fs.writeFileSync(file + '.bad', '{broken', 'utf8');
  // Corrupt main file: defaults are used and a backup copy is kept.
  fs.writeFileSync(file, '{broken', 'utf8');
  const c = new JsonStore(file, { count: 0 });
  assert.equal(c.get('count'), 0);
  assert.ok(fs.readdirSync(tempDir).some(n => n.startsWith('store.json.corrupt-')));
  assert.ok(fs.existsSync(file + '.bad'));
});

test('setup result connects the bots and env variables override it', () => {
  assert.equal(loadSetupResult(), null);
  assert.equal(resolveChannel('DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates', 'DISCORD_UPDATES_ROLE_ID', 'Updates'), null);

  saveSetupResult({
    guildId: '777777777777777777',
    guildName: 'Krynex HQ',
    channels: { krynexUpdates: '111111111111111111', robloxUpdates: '222222222222222222' },
    roles: { Updates: '333333333333333333', Roblox: '444444444444444444' }
  });
  assert.equal(fs.existsSync(setupResultFile()), true);
  const loaded = loadSetupResult();
  assert.equal(loaded.guildName, 'Krynex HQ');

  const update = resolveChannel('DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates', 'DISCORD_UPDATES_ROLE_ID', 'Updates');
  assert.deepEqual(update, { id: '111111111111111111', guildId: '777777777777777777', roleId: '333333333333333333', source: 'setup' });
  const roblox = resolveChannel('DISCORD_ROBLOX_CHANNEL_ID', 'robloxUpdates', 'DISCORD_ROBLOX_ROLE_ID', 'Roblox');
  assert.equal(roblox.id, '222222222222222222');
  assert.equal(roblox.roleId, '444444444444444444');

  process.env.DISCORD_UPDATE_CHANNEL_ID = '555555555555555555';
  process.env.DISCORD_UPDATES_ROLE_ID = '666666666666666666';
  const overridden = resolveChannel('DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates', 'DISCORD_UPDATES_ROLE_ID', 'Updates');
  assert.equal(overridden.id, '555555555555555555');
  assert.equal(overridden.roleId, '666666666666666666');
  assert.equal(overridden.source, 'env');

  // Invalid env ids are ignored so a typo does not silently break posting.
  process.env.DISCORD_UPDATE_CHANNEL_ID = 'not-a-channel';
  const fallback = resolveChannel('DISCORD_UPDATE_CHANNEL_ID', 'krynexUpdates', 'DISCORD_UPDATES_ROLE_ID', 'Updates');
  assert.equal(fallback.id, '111111111111111111');
  assert.equal(fallback.source, 'setup');
  delete process.env.DISCORD_UPDATE_CHANNEL_ID;
  delete process.env.DISCORD_UPDATES_ROLE_ID;
});

test('saveSetupResult preserves previously saved channels', () => {
  saveSetupResult({ channels: { extra: '999999999999999999' } });
  const loaded = loadSetupResult();
  assert.equal(loaded.channels.krynexUpdates, '111111111111111111');
  assert.equal(loaded.channels.extra, '999999999999999999');
});
