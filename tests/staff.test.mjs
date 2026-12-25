import test from 'node:test';
import assert from 'node:assert/strict';
import { isFounderOrAdmin, isKrynexStaff } from '../shared/staff.js';

function makeGuild() {
  const roles = new Map([
    ['r-founder', { id: 'r-founder', name: '👑 | Founder' }],
    ['r-admin', { id: 'r-admin', name: '🛡️ | Admin' }],
    ['r-mod', { id: 'r-mod', name: '🔨 | Moderator' }],
    ['r-support', { id: 'r-support', name: '🎫 | Support' }]
  ]);
  return { id: 'g1', ownerId: 'owner-1', roles: { cache: roles } };
}

const member = (id, roleIds = [], administrator = false) => ({
  id,
  roles: { cache: roleIds.map(rid => ({ id: rid })) },
  permissions: { has: flag => administrator && String(flag) === '8' }
});

test('Founder/Admin gate accepts owner, Admin permission and the Founder/Admin roles', () => {
  const guild = makeGuild();
  assert.equal(isFounderOrAdmin(member('owner-1', []), guild), true);
  assert.equal(isFounderOrAdmin(member('u2', [], true), guild), true);
  assert.equal(isFounderOrAdmin(member('u3', ['r-founder']), guild), true);
  assert.equal(isFounderOrAdmin(member('u4', ['r-admin']), guild), true);
  assert.equal(isFounderOrAdmin(member('u5', ['r-mod']), guild), false);
  assert.equal(isFounderOrAdmin(member('u6', ['r-support']), guild), false);
  assert.equal(isFounderOrAdmin(member('u7', []), guild), false);
});

test('staff check keeps Moderator and Support as staff for moderation commands', () => {
  const guild = makeGuild();
  assert.equal(isKrynexStaff(member('u5', ['r-mod']), guild), true);
  assert.equal(isKrynexStaff(member('u6', ['r-support']), guild), true);
  assert.equal(isKrynexStaff(member('u7', []), guild), false);
});
