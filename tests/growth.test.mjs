import test from 'node:test';
import assert from 'node:assert/strict';
import { pickInviteByDelta, inviteShareMessage, growthCommands, growthStats } from '../setup-bot/growth.js';

test('invite attribution picks the invite whose use count grew', () => {
  const before = new Map([['aaa', { uses: 3, inviterId: '1' }], ['bbb', { uses: 1, inviterId: '2' }]]);
  const after = new Map([['aaa', { uses: 3, inviterId: '1' }], ['bbb', { uses: 2, inviterId: '2' }]]);
  assert.deepEqual(pickInviteByDelta(before, after), { code: 'bbb', delta: 1, inviterId: '2' });

  // Brand-new invite with one use.
  const created = pickInviteByDelta(before, new Map([['aaa', { uses: 3 }], ['ccc', { uses: 1, inviterId: '3' }]]));
  assert.deepEqual(created, { code: 'ccc', delta: 1, inviterId: '3' });

  // No change -> no attribution (e.g. a bot or vanity join).
  assert.equal(pickInviteByDelta(before, new Map(before)), null);
});

test('invite share text carries the link and inviter, commands are growth-only', () => {
  const msg = inviteShareMessage('https://discord.gg/abc123', 'tester#0001');
  assert.match(msg, /https:\/\/discord\.gg\/abc123/);
  assert.match(msg, /tester#0001/);
  assert.match(msg, /KRYNEX/);
  const names = growthCommands.map(c => c.toJSON().name).sort();
  assert.deepEqual(names, ['invite', 'invites']);
  const stats = growthStats();
  assert.equal(typeof stats.totalTrackedJoins, 'number');
});
