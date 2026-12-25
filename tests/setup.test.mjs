import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, PermissionsBitField } from 'discord.js';
import {
  buildPlan, inviteUrl, ROLES, CATEGORIES, CHANNEL_PERMISSIONS, CATEGORY_OVERWRITES, TICKET_TYPES,
  channelDisplayName, roleDisplayName, plainName, matchKey
} from '../setup-bot/plan.js';
import { applyPlan, rawOverwrites } from '../setup-bot/apply.js';

const MEMBER_ROLE_NAMES = ['@everyone', 'Founder', 'Admin', 'Moderator', 'Support', 'Bots', 'Updates', 'Roblox', 'Member', 'Unverified'];

test('plan is complete, consistent and every channel uses emoji + separator', () => {
  const plan = buildPlan({
    inviteBots: true,
    botClientIds: { updateFeed: '111111111111111111', robloxWatch: '222222222222222222' }
  });
  assert.deepEqual(plan.stats, { roles: ROLES.length, categories: CATEGORIES.length, channels: plan.channels.length });
  assert.equal(plan.roles.length, 9);
  assert.equal(plan.categories.length, 6);
  assert.equal(plan.channels.length, 20);

  // Separator helpers: text channels use the fullwidth bar, everything else ASCII `|`.
  assert.equal(channelDisplayName('👋', 'welcome', ChannelType.GuildText), '👋｜welcome');
  assert.equal(channelDisplayName('🔊', 'General', ChannelType.GuildVoice), '🔊 | General');
  assert.equal(channelDisplayName('📌', 'INFO', ChannelType.GuildCategory), '📌 | INFO');
  assert.equal(roleDisplayName('👑', 'Founder'), '👑 | Founder');
  for (const raw of ['👋｜welcome', '🔊 | General', '📌 | INFO', '👑 | Founder', '🍯→honeypot', '🚀▏krynex-updates', 'general', 'KRYNEX Setup']) {
    assert.ok(plainName(raw).length > 0, raw);
  }
  assert.equal(matchKey('👋｜welcome'), 'welcome');
  assert.equal(matchKey('🍯→honeypot'), 'honeypot');
  assert.equal(matchKey('🚀▏krynex-updates'), 'krynex-updates');
  assert.equal(matchKey('KRYNEX Setup'), 'KRYNEX Setup');

  // Categories in exact top-to-bottom order with emoji + ` | `.
  assert.deepEqual(plan.categories.map(c => c.key), ['info', 'community', 'updates', 'tickets', 'voice', 'staff']);
  assert.deepEqual(plan.categories.map(c => c.name), ['📌 | INFO', '💬 | COMMUNITY', '📡 | UPDATES', '🎫 | TICKETS', '🔊 | VOICE', '🛡️ | STAFF']);

  // Roles carry emoji + ` | ` display names while keeping plain lookup names.
  assert.deepEqual(plan.roles.map(r => r.name), ['Founder', 'Admin', 'Moderator', 'Support', 'Bots', 'Updates', 'Roblox', 'Member', 'Unverified']);
  assert.ok(plan.roles.every(r => /^\S+ \| [A-Za-z]+$/.test(r.displayName)));

  // Channels: unique keys, emoji-prefixed, correct separator for their type.
  const keys = plan.channels.map(c => c.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(plan.channels.map(c => c.name)).size, plan.channels.length);
  for (const ch of plan.channels) {
    assert.ok(ch.emoji, ch.key);
    if (ch.type === ChannelType.GuildVoice) assert.ok(ch.name.startsWith(`${ch.emoji} | `), ch.name);
    else assert.ok(ch.name.startsWith(`${ch.emoji}｜`), ch.name);
    assert.ok(!ch.name.includes('--'), `${ch.name} must not contain Discord's mangled double dash`);
  }
  assert.ok(plan.channels.some(c => c.key === 'giveaways' && c.name === '🎉｜giveaways'));
  assert.ok(plan.channels.some(c => c.key === 'honeypot' && c.name === '🍯｜honeypot'));
  assert.ok(plan.channels.some(c => c.key === 'tickets' && c.name === '🎫｜tickets'));
  // Ticket topics: General Support plus Bug Reports and Giveaway Won (no Report a User / Appeal).
  assert.deepEqual(Object.keys(TICKET_TYPES), ['support', 'bug', 'giveaway']);
  assert.equal(TICKET_TYPES.support.label, 'General Support');
  assert.equal(TICKET_TYPES.bug.label, 'Bug Reports');
  assert.equal(TICKET_TYPES.giveaway.label, 'Giveaway Won');
  assert.ok(plan.channels.some(c => c.key === 'verify' && c.name === '✅｜verify'));
  assert.ok(plan.channels.some(c => c.key === 'krynexUpdates' && c.name === '🚀｜krynex-updates'));
  assert.ok(plan.channels.some(c => c.key === 'robloxUpdates' && c.name === '🎮｜roblox-updates'));
  assert.deepEqual(plan.channels.filter(c => c.category === 'voice').map(c => c.name), ['🎧 | General', '🌙 | Chill', '🔒 | Staff Lounge']);

  assert.ok(plan.protection.bannedWords.length >= 5 && plan.protection.presets.length === 3);
  assert.deepEqual(plan.inviteLinks.map(b => b.label), ['Update Feed', 'Roblox Watch']);

  const noIds = buildPlan({ inviteBots: true, botClientIds: {} });
  assert.equal(noIds.inviteLinks.length, 0);
  const noInvites = buildPlan({ inviteBots: false, botClientIds: { updateFeed: '111111111111111111' } });
  assert.equal(noInvites.inviteLinks.length, 0);

  const url = new URL(inviteUrl('111111111111111111', '777777777777777777'));
  assert.equal(url.hostname, 'discord.com');
  assert.equal(url.searchParams.get('client_id'), '111111111111111111');
  assert.equal(url.searchParams.get('guild_id'), '777777777777777777');
  assert.equal(url.searchParams.get('scope'), 'bot applications.commands');
  assert.ok(BigInt(url.searchParams.get('permissions')) > 0n);
});

test('plan overwrites are complete: all roles, explicit allow or deny on every permission', () => {
  const plan = buildPlan({ inviteBots: false });
  const everyoneFlag = PermissionsBitField.Flags.ViewChannel;
  assert.ok(CATEGORY_OVERWRITES.info.length === MEMBER_ROLE_NAMES.length);
  for (const cat of plan.categories) {
    assert.deepEqual(cat.overwrites.map(o => o.target).sort(), [...MEMBER_ROLE_NAMES].sort(), cat.key);
  }
  for (const ch of plan.channels) {
    assert.deepEqual(ch.overwrites.map(o => o.target).sort(), [...MEMBER_ROLE_NAMES].sort(), ch.key);
  }

  // rawOverwrites produces one overwrite per role for all channel permissions,
  // each permission either allowed or explicitly denied (never neutral).
  const roleIds = { '@everyone': '1' };
  plan.roles.forEach((r, i) => { roleIds[r.name] = String(i + 2); });
  for (const ch of plan.channels) {
    const raw = rawOverwrites(ch.overwrites, roleIds, '1');
    assert.equal(raw.length, MEMBER_ROLE_NAMES.length, ch.key);
    for (const ow of raw) {
      assert.equal(ow.type, 0); // role overwrite
      const allow = BigInt(ow.allow);
      const deny = BigInt(ow.deny);
      assert.equal(allow & deny, 0n, 'allow and deny must not overlap');
      for (const flag of CHANNEL_PERMISSIONS) {
        const bit = BigInt(PermissionsBitField.Flags[flag]);
        assert.equal((allow & bit) !== 0n || (deny & bit) !== 0n, true, `${ch.key}/${ow.id}/${flag} must be explicit`);
      }
    }
  }

  const channel = key => plan.channels.find(c => c.key === key);
  const perms = (key, target) => channel(key).overwrites.find(o => o.target === target).perms;

  // Welcome is only for verified members, read-only for them, staff can post.
  assert.equal(perms('welcome', '@everyone').ViewChannel, false);
  assert.equal(perms('welcome', 'Unverified').ViewChannel, false);
  assert.equal(perms('welcome', 'Member').ViewChannel, true);
  assert.equal(perms('welcome', 'Member').SendMessages, false);
  assert.equal(perms('welcome', 'Updates').SendMessages, false);
  assert.equal(perms('welcome', 'Bots').ManageMessages, true);
  // Verify is the only channel unverified users can see.
  assert.equal(perms('verify', '@everyone').ViewChannel, true);
  assert.equal(perms('verify', 'Unverified').ViewChannel, true);
  assert.equal(perms('verify', 'Unverified').AddReactions, false);
  assert.equal(perms('verify', 'Unverified').SendMessages, false);
  assert.equal(perms('verify', 'Member').ViewChannel, true);
  // Announcements: only Founder & Admin write; even Staff/Bots are read-only.
  assert.equal(perms('announcements', '@everyone').ViewChannel, false);
  assert.equal(perms('announcements', 'Unverified').ViewChannel, false);
  assert.equal(perms('announcements', 'Member').ViewChannel, true);
  assert.equal(perms('announcements', 'Member').SendMessages, false);
  assert.equal(perms('announcements', 'Member').AddReactions, true);
  assert.equal(perms('announcements', 'Support').SendMessages, false);
  assert.equal(perms('announcements', 'Moderator').SendMessages, false);
  assert.equal(perms('announcements', 'Bots').SendMessages, false);
  assert.equal(perms('announcements', 'Updates').SendMessages, false);
  assert.equal(perms('announcements', 'Roblox').SendMessages, false);
  assert.equal(perms('announcements', 'Admin').SendMessages, true);
  assert.equal(perms('announcements', 'Founder').SendMessages, true);
  // Everything except Verify is hidden from unverified accounts.
  for (const ch of plan.channels) {
    if (ch.key === 'verify') continue;
    assert.equal(perms(ch.key, '@everyone').ViewChannel, false, `${ch.key} hidden from @everyone`);
    assert.equal(perms(ch.key, 'Unverified').ViewChannel, false, `${ch.key} hidden from Unverified`);
  }
  // General chat: hidden until verified; pings and members can chat.
  assert.equal(perms('general', '@everyone').ViewChannel, false);
  assert.equal(perms('general', 'Unverified').ViewChannel, false);
  assert.equal(perms('general', 'Member').SendMessages, true);
  assert.equal(perms('general', 'Updates').SendMessages, true);
  assert.equal(perms('general', 'Roblox').SendMessages, true);
  // Giveaways: read-only for members, only bots post.
  assert.equal(perms('giveaways', 'Member').ViewChannel, true);
  assert.equal(perms('giveaways', 'Member').SendMessages, false);
  assert.equal(perms('giveaways', 'Member').AddReactions, true);
  assert.equal(perms('giveaways', 'Bots').SendMessages, true);
  // Honeypot trap: members can see bait + post (hidden from unverified), staff cannot type, bots can.
  assert.equal(perms('honeypot', '@everyone').ViewChannel, false);
  assert.equal(perms('honeypot', 'Unverified').ViewChannel, false);
  assert.equal(perms('honeypot', 'Member').ViewChannel, true);
  assert.equal(perms('honeypot', 'Member').ReadMessageHistory, true);
  assert.equal(perms('honeypot', 'Member').SendMessages, true);
  assert.equal(perms('honeypot', 'Founder').SendMessages, false);
  assert.equal(perms('honeypot', 'Founder').ViewChannel, true);
  assert.equal(perms('honeypot', 'Bots').SendMessages, true);
  // Staff-only channels are hidden from members and Updates/Roblox pings.
  assert.equal(perms('modLogs', 'Member').ViewChannel, false);
  assert.equal(perms('modLogs', 'Updates').ViewChannel, false);
  assert.equal(perms('modLogs', 'Support').ViewChannel, true);
  assert.equal(perms('tickets', 'Member').ViewChannel, true);
  assert.equal(perms('tickets', 'Member').SendMessages, false);
  // Voice: members can connect, everyone else is hidden, no text chat.
  assert.equal(perms('voiceGeneral', 'Member').Connect, true);
  assert.equal(perms('voiceGeneral', 'Member').Speak, true);
  assert.equal(perms('voiceGeneral', 'Member').SendMessages, false);
  assert.equal(perms('voiceGeneral', '@everyone').ViewChannel, false);
  assert.ok((everyoneFlag & BigInt(PermissionsBitField.Flags.ViewChannel)) > 0n);
});

function fakeGuild() {
  let seq = 1000;
  const roles = new Map();
  const channels = [];
  const positionCalls = [];
  const rolePositionCalls = [];
  const botsAssigned = [];
  let deleted = 0;

  const overwriteCache = raw => {
    const map = new Map();
    for (const ow of raw || []) map.set(String(ow.id), { id: String(ow.id), allow: BigInt(ow.allow), deny: BigInt(ow.deny) });
    return { cache: map };
  };

  const makeChannel = (opts, existing = null) => {
    const ch = existing || {
      id: String(++seq),
      _edits: [],
      permissionOverwrites: { cache: new Map() },
      parentId: opts.parent ?? null,
      type: opts.type,
      name: opts.name,
      topic: opts.type === ChannelType.GuildText ? (opts.topic ?? '') : undefined,
      rateLimitPerUser: opts.type === ChannelType.GuildText ? (opts.rateLimitPerUser ?? 0) : undefined,
      userLimit: opts.type === ChannelType.GuildVoice ? (opts.userLimit ?? 0) : undefined,
      rawPosition: 0,
      position: 0,
      async edit(patch) {
        this._edits.push(patch);
        if ('parent' in patch) this.parentId = patch.parent;
        if ('permissionOverwrites' in patch) this.permissionOverwrites = overwriteCache(patch.permissionOverwrites);
        const { parent, permissionOverwrites, ...rest } = patch;
        Object.assign(this, rest);
        return this;
      }
    };
    if (opts.permissionOverwrites) ch.permissionOverwrites = overwriteCache(opts.permissionOverwrites);
    return ch;
  };

  const everyone = { id: '777777777777777777', name: '@everyone', managed: false };
  roles.set('everyone', everyone);
  const admin = {
    id: '2', name: 'Admin', managed: false, color: 0, hoist: false, mentionable: false,
    position: 1, permissions: new PermissionsBitField(['ManageGuild']),
    async edit(patch) {
      this._edits = patch;
      if (patch.name) this.name = patch.name;
      if (patch.colors?.primaryColor !== undefined) this.color = patch.colors.primaryColor;
      if (patch.hoist !== undefined) this.hoist = patch.hoist;
      if (patch.mentionable !== undefined) this.mentionable = patch.mentionable;
      if (patch.permissions) this.permissions = new PermissionsBitField(patch.permissions);
      return this;
    }
  };
  roles.set(admin.name, admin);
  let setupManaged = { id: '3', name: 'KRYNEX Setup', managed: true, position: 0, tags: { botId: '999' } };
  roles.set('KRYNEX Setup', setupManaged);

  const existingWelcome = makeChannel({ type: ChannelType.GuildText, name: 'welcome', parent: null });
  existingWelcome.id = '900';
  channels.push(existingWelcome);

  const botState = new Map();

  const guild = {
    id: '777777777777777777',
    ownerId: '1395052867077017731',
    name: 'Test Guild',
    async fetch() { return this; },
    roles: {
      everyone,
      cache: {
        find: fn => [...roles.values()].find(fn),
        get: id => [...roles.values()].find(r => r.id === id),
        has: id => [...roles.values()].some(r => r.id === id),
        values: () => roles.values(),
        set: (id, role) => roles.set(id, role),
        get size() { return roles.size; }
      },
      async fetch() { return this.cache; },
      async setPositions(payload) {
        rolePositionCalls.push(payload);
        for (const p of payload) {
          const role = [...roles.values()].find(r => r.id === p.role);
          if (role) role.position = p.position;
        }
      },
      async create(opts) {
        const role = {
          id: String(++seq), name: opts.name, managed: false, position: 1,
          color: opts.colors?.primaryColor ?? 0, hoist: !!opts.hoist, mentionable: !!opts.mentionable,
          permissions: new PermissionsBitField(opts.permissions || []),
          async edit(patch) { Object.assign(this, { name: patch.name ?? this.name }); return this; }
        };
        roles.set(role.name, role);
        return role;
      },
      async delete() { deleted++; throw new Error('must never delete roles'); }
    },
    channels: {
      cache: {
        find: fn => channels.find(fn),
        get: id => channels.find(c => c.id === id),
        values: () => channels.values(),
        set: (id, ch) => { if (!channels.some(c => c.id === id)) channels.push(ch); return ch; },
        filter: fn => {
          const arr = channels.filter(fn);
          return {
            values: () => arr.values(),
            sort: cmp => ({ values: () => [...arr].sort(cmp).values() })
          };
        }
      },
      async fetch() { return this.cache; },
      async create(opts) {
        const ch = makeChannel(opts);
        ch.rawPosition = channels.length;
        channels.push(ch);
        return ch;
      },
      async setPositions(payload) {
        positionCalls.push(payload);
        for (const p of payload) {
          const ch = channels.find(c => c.id === (p.id ?? p.channel));
          if (ch) ch.position = p.position;
        }
        return this;
      },
      async delete() { deleted++; throw new Error('must never delete channels'); }
    },
    members: {
      async fetch(id) {
        if (!botState.has(id)) throw new Error('no bot members in unit test');
        const state = botState.get(id);
        return {
          id,
          user: { username: `bot-${id.slice(-4)}` },
          roles: {
            cache: new Set(state.roles),
            add: async roleId => { state.roles.add(roleId); state.added.push(roleId); }
          }
        };
      }
    }
  };
  return {
    guild, channels, roles, positionCalls, rolePositionCalls, botsAssigned, botState,
    get deleted() { return deleted; }, existingWelcome, admin, setupManaged
  };
}

test('applyPlan creates missing pieces, renames legacy names, aligns positions/overwrites and never deletes', async () => {
  const { guild, channels, roles, positionCalls, existingWelcome, admin, deleted } = fakeGuild();
  const plan = buildPlan({ inviteBots: false });
  const progress = [];
  const botIds = ['1585450509597286562', '1585454385700536482'];
  const result = await applyPlan(guild, plan, { onProgress: p => progress.push(p), botIds });

  assert.deepEqual(result.errors, []);
  const adminDef = plan.roles.find(r => r.name === 'Admin');
  assert.equal(result.rolesExisting.includes('Admin'), true);
  assert.equal(result.rolesUpdated.includes('Admin'), true);
  assert.equal(admin.name, adminDef.displayName);
  assert.equal(admin.name, '🛡️ | Admin');
  assert.equal(result.rolesCreated.length, plan.roles.length - 1);
  assert.equal(result.categoriesCreated.length, plan.categories.length);
  assert.equal(result.channelsCreated.length, plan.channels.length - 1);
  assert.deepEqual(result.channelsUpdated, ['welcome']);
  assert.equal(Object.keys(result.channelIds).filter(k => !k.startsWith('cat:')).length, plan.channels.length);
  assert.equal(Object.keys(result.channelIds).filter(k => k.startsWith('cat:')).length, plan.categories.length);
  assert.equal(progress.length, plan.roles.length + plan.categories.length + plan.channels.length);
  assert.equal(guild.roles.everyone.id, guild.id);
  assert.equal(typeof deleted, 'number');

  // Existing plain #welcome was adopted, renamed to emoji style, moved into INFO.
  assert.equal(channels.includes(existingWelcome), true);
  assert.equal(existingWelcome.name, '👋｜welcome');
  assert.equal(existingWelcome.parentId, result.channelIds['cat:info']);
  const welcomeEdit = existingWelcome._edits.find(e => e.permissionOverwrites);
  assert.ok(welcomeEdit && Array.isArray(welcomeEdit.permissionOverwrites));
  assert.equal(welcomeEdit.permissionOverwrites.length, MEMBER_ROLE_NAMES.length);
  const everyoneOw = welcomeEdit.permissionOverwrites.find(o => o.id === guild.id);
  const modRoleId = result.roleIds.Moderator;
  const modOw = welcomeEdit.permissionOverwrites.find(o => o.id === modRoleId);
  assert.equal((BigInt(everyoneOw.deny) & BigInt(PermissionsBitField.Flags.ViewChannel)) !== 0n, true);
  assert.equal((BigInt(everyoneOw.deny) & BigInt(PermissionsBitField.Flags.SendMessages)) !== 0n, true);
  assert.equal((BigInt(modOw.allow) & BigInt(PermissionsBitField.Flags.ManageMessages)) !== 0n, true);
  assert.equal(modOw.type, 0); // OverwriteType.Role === 0

  // New channels get raw overwrite arrays with explicit allow + deny for every role.
  const updates = channels.find(c => c.name === '🚀｜krynex-updates');
  assert.ok(updates);
  assert.equal(updates.parentId, result.channelIds['cat:updates']);
  assert.equal(result.channelIds.krynexUpdates, updates.id);
  assert.equal(channels.find(c => c.type === ChannelType.GuildCategory && c.name === '📡 | UPDATES').id, result.channelIds['cat:updates']);

  // Role hierarchy: bot managed role stays on top, custom roles in plan order below it.
  assert.equal(result.rolesReordered, true);
  assert.ok(roles.get('KRYNEX Setup').position > roles.get(plan.roles[0].displayName).position);

  // Category order and channel order were sent to Discord in plan order.
  assert.equal(result.channelsReordered, true);
  assert.ok(positionCalls.length >= 1);
  const finalPayload = positionCalls[positionCalls.length - 1];
  for (const def of plan.categories) {
    const ch = channels.find(c => c.id === result.channelIds[`cat:${def.key}`]);
    assert.equal(ch.position, plan.categories.indexOf(def), `category ${def.key} position`);
  }
  for (const catDef of plan.categories) {
    const kids = channels
      .filter(c => c.parentId === result.channelIds[`cat:${catDef.key}`])
      .sort((a, b) => a.position - b.position);
    const expected = plan.channels.filter(c => c.category === catDef.key).map(c => c.name);
    assert.deepEqual(kids.map(c => c.name), expected, `channel order in ${catDef.key}`);
    kids.forEach((c, i) => assert.equal(c.position, i));
  }
  assert.ok(finalPayload.length >= plan.categories.length + plan.channels.length);

  // Bots listed in botIds did not exist in fake members → warnings, no errors.
  assert.equal(result.warnings.filter(w => w.startsWith('bot role')).length, 2);

  // Second run is idempotent: nothing new, nothing edited, nothing reordered.
  const again = await applyPlan(guild, plan);
  assert.equal(again.rolesCreated.length, 0);
  assert.equal(again.rolesExisting.length, plan.roles.length);
  assert.equal(again.rolesUpdated.length, 0);
  assert.equal(again.categoriesCreated.length, 0);
  assert.equal(again.categoriesExisting.length, plan.categories.length);
  assert.equal(again.channelsCreated.length, 0);
  assert.equal(again.channelsUpdated.length, 0, `unexpected updates: ${again.channelsUpdated.join(', ')}`);
  assert.equal(again.channelsReordered, false);
  assert.equal(again.errors.length, 0);
  assert.equal(channels.length, plan.categories.length + plan.channels.length);
  assert.equal(roles.size, 3 + plan.roles.length - 1); // everyone + managed bot role + 9 custom roles
});

test('applyPlan repairs legacy/mangled names from earlier runs', async () => {
  const { guild, channels } = fakeGuild();
  const plan = buildPlan({ inviteBots: false });
  // Simulate a server where earlier setup versions created plain/odd names.
  const infoCat = {
    id: '5000', type: ChannelType.GuildCategory, name: '📢 | INFO', rawPosition: 0, position: 0,
    parentId: null, permissionOverwrites: { cache: new Map() }, _edits: [],
    async edit(patch) { this._edits.push(patch); Object.assign(this, patch); return this; }
  };
  const legacyUpdates = {
    id: '5001', type: ChannelType.GuildText, name: '🚀▏krynex-updates', parentId: null, topic: '', rateLimitPerUser: 0,
    rawPosition: 1, position: 1, permissionOverwrites: { cache: new Map() }, _edits: [],
    async edit(patch) {
      this._edits.push(patch);
      if ('parent' in patch) this.parentId = patch.parent;
      if ('permissionOverwrites' in patch) {
        const map = new Map();
        for (const ow of patch.permissionOverwrites) map.set(String(ow.id), { id: String(ow.id), allow: BigInt(ow.allow), deny: BigInt(ow.deny) });
        this.permissionOverwrites = { cache: map };
      }
      const { parent, permissionOverwrites, ...rest } = patch;
      Object.assign(this, rest);
      return this;
    }
  };
  // Remove the default #welcome so legacyUpdates is the only pre-existing channel.
  const idx = channels.findIndex(c => c.id === '900');
  if (idx >= 0) channels.splice(idx, 1);
  channels.push(infoCat, legacyUpdates);

  const res = await applyPlan(guild, plan);
  assert.deepEqual(res.errors, []);
  assert.equal(res.categoriesExisting.length, 1); // INFO reused
  const updatesDef = plan.channels.find(c => c.key === 'krynexUpdates');
  assert.equal(res.channelIds.krynexUpdates, '5001');
  assert.equal(legacyUpdates.name, updatesDef.name);
  assert.equal(legacyUpdates.parentId, res.channelIds['cat:updates']);
  assert.equal(res.channelIds['cat:info'], '5000');
  assert.ok(res.channelsUpdated.includes('krynex-updates'));
  const catOrder = plan.categories.map(c => channels.find(x => x.id === res.channelIds[`cat:${c.key}`]));
  assert.deepEqual(catOrder.map(c => c.name), plan.categories.map(c => c.name));
  assert.deepEqual(catOrder.map(c => c.position), [0, 1, 2, 3, 4, 5]);
});
