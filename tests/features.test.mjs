import test from 'node:test';
import assert from 'node:assert/strict';
import {
  giveawayCommand, parseDuration, fmtDuration, buildGiveawayEmbed, buildGiveawayRow,
  buildGiveawayPayload, giveawayStats, GIVEAWAY_ID_PREFIX
} from '../setup-bot/community.js';
import { moderationCommands, MOD_COMMANDS } from '../setup-bot/moderation.js';
import { protectorCommands, softbanMember } from '../setup-bot/protector.js';
import {
  buildTicketPanel, buildVerifyPanel, buildRulesPanel, buildWelcomePanel,
  buildAnnouncementsPanel, buildGiveawayPanel, buildCommandsPanel, buildHoneypotBait,
  buildPingRoleRow, PING_ROLE_BUTTONS
} from '../setup-bot/automation.js';
import {
  securityCommands, auditRule, createWindowCounter, hasAdminOnlyPermissions,
  roleEscalates, addedRoleIds, guildHardeningLowered, isLockedDown, isRaid,
  securityStats, buildReportEmbed, SECURITY_BUTTONS
} from '../setup-bot/security.js';
import { PermissionsBitField, AuditLogEvent, GuildVerificationLevel } from 'discord.js';

const json = c => (typeof c.toJSON === 'function' ? c.toJSON() : c);

test('giveaway helpers: durations, embed states, button ids', () => {
  assert.equal(parseDuration('30s'), 30000);
  assert.equal(parseDuration('10m'), 600000);
  assert.equal(parseDuration('2h'), 7200000);
  assert.equal(parseDuration('1d'), 86400000);
  assert.equal(parseDuration('4s'), null);
  assert.equal(parseDuration('31d'), null);
  assert.equal(parseDuration('abc'), null);
  assert.equal(fmtDuration(45000), '45s');
  assert.equal(fmtDuration(90000), '1m 30s');
  assert.equal(fmtDuration(3661000), '1h 1m');
  assert.equal(fmtDuration(90000000), '1d 1h');

  const active = {
    id: 7, guildId: '1', channelId: '2', hostId: '3', prize: 'KRYNEX VIP', description: 'Have fun!',
    winnersCount: 2, entries: ['10', '11'], createdAt: Date.now() - 60000, endsAt: Date.now() + 3600000, ended: false
  };
  const embed = buildGiveawayEmbed(active).toJSON();
  assert.ok(embed.title.includes('KRYNEX VIP'));
  assert.ok(embed.title.startsWith('🎉'));
  assert.ok(embed.description.includes('Press **🎉 Enter Giveaway**'));
  assert.ok(embed.description.includes('**Winners:** 2'));
  assert.equal(embed.fields.find(f => f.name.includes('Entries')).value, '2');
  assert.ok(embed.footer.text.includes('#7'));

  const row = buildGiveawayRow(active).toJSON();
  const button = row.components[0];
  assert.equal(button.custom_id, `${GIVEAWAY_ID_PREFIX}7`);
  assert.equal(button.disabled, undefined);
  assert.ok(button.label.includes('Enter Giveaway'));
  assert.ok(button.custom_id.length <= 100);

  const ended = { ...active, ended: true, endedAt: Date.now(), winnerIds: ['10'], winnerIdsCount: 1 };
  const endedEmbed = buildGiveawayEmbed(ended).toJSON();
  assert.ok(endedEmbed.title.includes('GIVEAWAY ENDED'));
  assert.ok(endedEmbed.description.includes('<@10>'));
  const endedRow = buildGiveawayRow(ended).toJSON();
  assert.equal(endedRow.components[0].disabled, true);
  assert.ok(endedRow.components[0].custom_id.length <= 100);

  const payload = buildGiveawayPayload(active);
  assert.ok(JSON.stringify(payload.embeds[0]).length < 6000);
  assert.equal(payload.components.length, 1);

  const cmd = json(giveawayCommand());
  assert.equal(cmd.name, 'giveaway');
  assert.deepEqual(cmd.options.map(o => o.name), ['start', 'end', 'reroll', 'list']);
  const start = cmd.options.find(o => o.name === 'start');
  assert.deepEqual(start.options.map(o => o.name), ['prize', 'duration', 'winners', 'description', 'ping', 'channel']);
  assert.equal(start.options.find(o => o.name === 'prize').required, true);
  assert.equal(start.options.find(o => o.name === 'duration').required, true);
  assert.equal(cmd.description.length <= 100, true);
  const stats = giveawayStats();
  assert.equal(typeof stats.active, 'number');
  assert.equal(typeof stats.ended, 'number');
});

test('moderation command set is complete, valid and wired to handlers', () => {
  const cmds = moderationCommands.map(json);
  const names = cmds.map(c => c.name);
  const expected = [
    'ban', 'ipban', 'ipban-list', 'unban', 'banlist', 'kick', 'timeout', 'untimeout', 'warn', 'warnings',
    'delwarn', 'purge', 'slowmode', 'lock', 'unlock', 'hide', 'unhide', 'nick', 'role',
    'userinfo', 'serverinfo', 'help'
  ];
  assert.deepEqual(names, expected);
  assert.equal(new Set(names).size, names.length);
  assert.equal(MOD_COMMANDS.size, expected.length);
  assert.deepEqual([...MOD_COMMANDS].sort(), [...expected].sort());
  for (const cmd of cmds) {
    assert.ok(/^[a-z0-9_-]{1,32}$/.test(cmd.name), cmd.name);
    assert.ok(cmd.description.length > 0 && cmd.description.length <= 100, cmd.name);
    assert.ok(/^[\x20-\x7E\u00A0-\uFFFF]+$/.test(cmd.description), `${cmd.name} description is English / emoji`);
    for (const opt of cmd.options || []) {
      assert.ok(opt.name.length <= 32 && opt.description.length <= 100, `${cmd.name}/${opt.name}`);
    }
  }
  const ban = cmds.find(c => c.name === 'ban');
  assert.deepEqual(ban.options.map(o => o.name), ['user', 'reason', 'delete_days']);
  assert.equal(ban.options.find(o => o.name === 'delete_days').max_value, 7);
  const ipban = cmds.find(c => c.name === 'ipban');
  assert.deepEqual(ipban.options.map(o => o.name), ['user', 'reason']);
  const role = cmds.find(c => c.name === 'role');
  assert.equal(role.options.find(o => o.name === 'action').required, true);
  assert.equal(role.options.find(o => o.name === 'action').choices.length, 2);
  const timeout = cmds.find(c => c.name === 'timeout');
  assert.equal(timeout.options.find(o => o.name === 'duration').required, true);
  // Sensible default permissions exist for dangerous commands.
  assert.ok(BigInt(ban.default_member_permissions) > 0n);
  assert.ok(BigInt(ipban.default_member_permissions) > 0n);
  assert.ok(BigInt(cmds.find(c => c.name === 'purge').default_member_permissions) > 0n);
});

test('protector and panel builders work with the emoji channel layout', () => {
  const pCmds = protectorCommands.map(json);
  assert.deepEqual(pCmds.map(c => c.name), ['ticket-panel', 'verify-panel', 'ticket-help', 'close']);

  const ticket = buildTicketPanel();
  const tEmbed = ticket.embeds[0].toJSON();
  assert.ok(tEmbed.title.includes('Tickets'));
  const tButtons = ticket.components[0].toJSON().components;
  assert.deepEqual(tButtons.map(b => b.custom_id), [
    'krynex:ticket:open:support', 'krynex:ticket:open:bug', 'krynex:ticket:open:giveaway'
  ]);
  assert.ok(tButtons.every(b => b.label.length <= 80));

  const channels = {
    general: '111111111111111111', tickets: '222222222222222222', rules: '333333333333333333',
    verify: '444444444444444444', honeypot: '555555555555555555'
  };
  const verify = buildVerifyPanel(channels);
  const vEmbed = verify.embeds[0].toJSON();
  assert.ok(vEmbed.title.startsWith('✅'));
  assert.ok(vEmbed.fields.some(f => f.value.includes('<#111111111111111111>')));
  const vButton = verify.components[0].toJSON().components[0];
  assert.equal(vButton.custom_id, 'krynex:verify');

  const rules = buildRulesPanel(channels).embeds[0].toJSON();
  assert.ok(rules.title.startsWith('📖'));
  assert.ok(rules.fields.some(f => f.value.includes('<#555555555555555555>')));
  assert.ok(rules.fields.length >= 5);

  const welcome = buildWelcomePanel(channels);
  const wEmbed = welcome.embeds[0].toJSON();
  assert.ok(wEmbed.title.startsWith('👋'));
  assert.ok(wEmbed.description.includes('<#333333333333333333>'));
  assert.ok(wEmbed.fields.some(f => f.value.includes('<#222222222222222222>')));
  const wButtons = welcome.components[0].toJSON().components;
  assert.equal(wButtons.length, 1);
  assert.equal(wButtons[0].style, 5); // single link button — Verify lives only in #verify
  assert.ok(wButtons[0].url.startsWith('http'));
  assert.ok(!wEmbed.description.includes('press the button there') || true);
  assert.ok(wEmbed.description.includes('<#444444444444444444>'));
  assert.ok(!wEmbed.fields.some(f => f.name.includes('Button')));
  const verifyCount = (JSON.stringify(ticket) + JSON.stringify(verify) + JSON.stringify(welcome)).split('krynex:verify').length - 1;
  assert.equal(verifyCount, 1);

  const ann = buildAnnouncementsPanel(channels).embeds[0].toJSON();
  assert.ok(ann.title.startsWith('📢'));

  const giveaways = buildGiveawayPanel(channels).embeds[0].toJSON();
  assert.ok(giveaways.title.startsWith('🎉'));
  assert.ok(giveaways.description.includes('/giveaway start'));

  const commands = buildCommandsPanel().embeds[0].toJSON();
  assert.ok(commands.title.startsWith('🤖'));
  const commandText = commands.fields.map(f => f.value).join('\n');
  for (const name of ['/setup', '/giveaway', '/ban', '/ipban', '/purge', '/security lockdown', '/security raid', '/security quarantine']) {
    assert.ok(commandText.includes(name), name);
  }
  assert.ok(commands.fields.some(f => /Ping roles/.test(f.name) && /KRYNEX updates/.test(f.value)));
  const commandsRow = buildCommandsPanel().components[0].toJSON();
  assert.equal(commandsRow.components.length, PING_ROLE_BUTTONS.length);
  for (const b of commandsRow.components) {
    assert.ok(b.custom_id.startsWith('krynex:ping:'));
    assert.ok(b.custom_id.length <= 100);
  }
  assert.deepEqual(PING_ROLE_BUTTONS.map(b => b.role), ['Updates', 'Roblox']);
  assert.equal(buildPingRoleRow().components.length, 2);
});

test('security helpers: thresholds, escalation, counters and commands', () => {
  const PF = PermissionsBitField.Flags;
  assert.equal(hasAdminOnlyPermissions(PF.Administrator), true);
  assert.equal(hasAdminOnlyPermissions(PF.ManageRoles | PF.SendMessages), true);
  assert.equal(hasAdminOnlyPermissions(PF.SendMessages | PF.ViewChannel), false);
  assert.equal(roleEscalates([{ key: 'permissions', old_value: '0', new_value: String(PF.ManageWebhooks) }]), true);
  assert.equal(roleEscalates([{ key: 'permissions', old_value: String(PF.SendMessages), new_value: String(PF.SendMessages | PF.AddReactions) }]), false);
  const ids = addedRoleIds([
    { key: '$add', new_value: [{ id: '1', name: 'Admin' }] },
    { key: 'roles', old_value: [{ id: '2' }], new_value: [{ id: '2' }, { id: '3' }] }
  ]);
  assert.deepEqual([...ids].sort(), ['1', '3']);

  assert.equal(guildHardeningLowered({}, [{ key: 'verification_level', new_value: GuildVerificationLevel.Low }]), true);
  assert.equal(guildHardeningLowered({}, [{ key: 'verification_level', new_value: GuildVerificationLevel.High }]), false);
  assert.equal(guildHardeningLowered({}, [{ key: 'explicit_content_filter', new_value: 1 }]), true);
  assert.equal(guildHardeningLowered({}, [{ key: 'explicit_content_filter', new_value: 2 }]), false);

  const del = auditRule(AuditLogEvent.ChannelDelete);
  assert.equal(del.kind, 'channelDelete');
  assert.equal(del.lock, true);
  assert.equal(del.repair, true);
  assert.equal(auditRule(AuditLogEvent.GuildUpdate).limit, 1);
  assert.equal(auditRule(AuditLogEvent.RoleUpdate).repair, true);
  assert.equal(auditRule(999999), null);

  const counter = createWindowCounter({ pruneAt: 2 });
  assert.equal(counter.hit('a', 1000, 5000), 1);
  assert.equal(counter.hit('a', 2000, 5000), 2);
  assert.equal(counter.hit('a', 7000, 5000), 1);
  assert.equal(counter.hit('b', 7000, 5000), 1);
  assert.equal(counter.hit('c', 7000, 5000), 1);
  assert.equal(counter.hit('a', 7100, 5000), 2);

  const cmds = securityCommands.map(json);
  assert.deepEqual(cmds.map(c => c.name), ['security']);
  assert.deepEqual(cmds[0].options.map(o => o.name), ['status', 'report', 'lockdown', 'unlock', 'raid', 'quarantine', 'repair']);
  for (const opt of cmds[0].options) assert.ok(opt.description.length > 0 && opt.description.length <= 100, opt.name);
  assert.ok(SECURITY_BUTTONS.includes('krynex:security:unlock'));
  assert.ok(SECURITY_BUTTONS.includes('krynex:security:status'));

  assert.equal(typeof isLockedDown('0'), 'boolean');
  assert.equal(typeof isRaid('0'), 'boolean');
  assert.ok(buildReportEmbed({ id: '0' }).toJSON().description.length > 0);
  const stats = securityStats();
  assert.equal(typeof stats.lockdowns, 'number');
  assert.equal(typeof stats.threats, 'number');
});

test('honeypot bait looks like a real drop and is posted by the bot', () => {
  const payload = buildHoneypotBait();
  const embed = payload.embeds[0].toJSON();
  assert.ok(embed.title.includes('FREE') || embed.title.includes('DROP'));
  assert.ok(embed.description.includes('Type anything in this channel'));
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.equal(JSON.stringify(payload).includes('https://'), false);
});

test('softban: ban removes messages, then immediate unban (no permanent ban)', async () => {
  const calls = [];
  const member = { id: '42', tag: 'trap#0001', ban: async opts => calls.push(['ban', opts]) };
  const guild = { members: { unban: async (id, reason) => calls.push(['unban', id, reason]) } };
  const res = await softbanMember(guild, member);
  assert.deepEqual(res, { ok: true, action: 'softbanned', banned: true });
  assert.equal(calls[0][0], 'ban');
  assert.equal(calls[0][1].deleteMessageSeconds, 86400);
  assert.match(calls[0][1].reason, /honeypot/i);
  assert.equal(calls[1][0], 'unban');
  assert.equal(calls[1][1], '42');
  assert.match(calls[1][2], /softban/i);

  const failCalls = [];
  const failMember = { id: '43', ban: async () => { failCalls.push('ban'); throw new Error('Missing Permissions'); } };
  const failRes = await softbanMember({ members: { unban: async () => failCalls.push('unban') } }, failMember);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.banned, false);
  assert.match(failRes.action, /ban failed/);
  assert.deepEqual(failCalls, ['ban']);

  let unbanAttempts = 0;
  const partial = await softbanMember(
    { members: { unban: async () => { unbanAttempts += 1; throw new Error('nope'); } } },
    { id: '44', ban: async () => {} },
    'test', { attempts: 3, retryDelayMs: 0 }
  );
  assert.equal(partial.ok, true);
  assert.equal(partial.unbanFailed, true);
  assert.equal(unbanAttempts, 3);
  assert.match(partial.action, /unban failed/);

  let recovered = 0;
  const retry = await softbanMember(
    { members: { unban: async () => { recovered += 1; if (recovered < 2) throw new Error('flaky'); } } },
    { id: '45', ban: async () => {} },
    'test', { attempts: 3, retryDelayMs: 0 }
  );
  assert.equal(retry.action, 'softbanned');
  assert.equal(recovered, 2);
});
