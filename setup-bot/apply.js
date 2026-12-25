/**
 * Applies the /setup plan to a guild. Safe to run repeatedly:
 *  - roles, categories and channels are matched by emoji-stripped name and reused
 *  - old plain names are renamed to the emoji + `｜` style
 *  - untouched Discord default categories/channels (Text Channels / Voice
 *    Channels and their #general channels) are renamed and adopted instead of
 *    leaving clutter behind
 *  - categories, channels and role hierarchy are positioned exactly in plan order
 *  - every permission overwrite is written explicitly (✅ allow / ❌ deny) for
 *    every role, so the Discord UI never shows neutral "—" slots
 *  - the announcement bots receive the Bots role
 *  - nothing is ever deleted
 */
import { ChannelType, OverwriteType, PermissionsBitField } from 'discord.js';
import { CHANNEL_PERMISSIONS, DEFAULT_CATEGORY_NAMES, GENERIC_CHANNEL_NAMES, matchKey, plainName } from './plan.js';

function lower(s) {
  return String(s || '').trim().toLowerCase();
}

/** Emoji/bar-insensitive lookup key (`👋｜welcome`, `👋--welcome` and `welcome` all → `welcome`). */
function lookupKey(name) {
  return lower(matchKey(name));
}

function cachePut(guild, item) {
  if (item && item.id && guild.channels?.cache?.set) guild.channels.cache.set(item.id, item);
}

function errText(e) {
  return e && e.message ? e.message : String(e);
}

export function rawOverwrites(overwrites, roleIds, guildId) {
  const wanted = new Map((overwrites || []).map(o => [o.target, o.perms || {}]));
  const targets = [['@everyone', guildId]];
  for (const [name, id] of Object.entries(roleIds || {})) {
    if (name !== '@everyone' && id) targets.push([name, id]);
  }
  const out = [];
  for (const [target, id] of targets) {
    if (!id) continue;
    const perms = wanted.get(target) || {};
    let allow = 0n;
    let deny = 0n;
    for (const flag of CHANNEL_PERMISSIONS) {
      const raw = PermissionsBitField.Flags[flag];
      if (raw === undefined) continue;
      const bit = BigInt(raw);
      // Every channel permission is explicit: checked when true, X when not.
      if (perms[flag] === true) allow |= bit;
      else deny |= bit;
    }
    out.push({ id: String(id), type: OverwriteType.Role, allow: allow.toString(), deny: deny.toString() });
  }
  return out;
}

function overwriteEntries(ow) {
  if (!ow) return [];
  if (ow.cache && typeof ow.cache.values === 'function') return [...ow.cache.values()];
  if (Array.isArray(ow)) return ow;
  if (typeof ow.values === 'function' && !ow.id) return [...ow.values()];
  if (ow.id) return [ow];
  return [];
}

function overwriteMap(list) {
  const out = new Map();
  for (const item of overwriteEntries(list)) {
    if (!item || !item.id) continue;
    const allow = item.allow?.bitfield ?? item.allow ?? 0;
    const deny = item.deny?.bitfield ?? item.deny ?? 0;
    out.set(String(item.id), { allow: BigInt(allow), deny: BigInt(deny) });
  }
  return out;
}

/** True when a channel's stored overwrites already equal the explicit plan. */
export function overwritesMatch(channel, raw) {
  const current = overwriteMap(channel?.permissionOverwrites?.cache || channel?.permissionOverwrites);
  if (current.size !== raw.length) return false;
  for (const ow of raw) {
    const cur = current.get(ow.id);
    if (!cur) return false;
    if (cur.allow !== BigInt(ow.allow) || cur.deny !== BigInt(ow.deny)) return false;
  }
  return true;
}

async function adoptDefaultCategory(guild, def) {
  const names = def.key === 'community' ? DEFAULT_CATEGORY_NAMES.text : def.key === 'voice' ? DEFAULT_CATEGORY_NAMES.voice : null;
  if (!names) return null;
  const childrenOf = cat => guild.channels.cache.filter(c => c.parentId === cat.id);
  const candidates = guild.channels.cache
    .filter(c => c.type === ChannelType.GuildCategory && names.includes(lookupKey(c.name)))
    .sort((a, b) => a.rawPosition - b.rawPosition);
  for (const cat of candidates.values()) {
    const children = [...childrenOf(cat).values()];
    const plain = children.every(c => {
      const allowedType = def.key === 'community' ? c.type === ChannelType.GuildText : c.type === ChannelType.GuildVoice;
      return allowedType && GENERIC_CHANNEL_NAMES.includes(lookupKey(c.name));
    });
    if (plain && children.length >= 1) return cat;
  }
  return null;
}

async function alignRolePositions(guild, plan, result) {
  await guild.roles.fetch();
  const custom = plan.roles
    .map(def => guild.roles.cache.get(result.roleIds[def.name]))
    .filter(Boolean);
  const planIds = new Set(custom.map(r => r.id));
  const others = [...guild.roles.cache.values()].filter(r => r.id !== guild.id && !planIds.has(r.id));
  const ownBotId = guild.client?.user?.id || guild.members?.me?.id || '';
  const byPos = (a, b) => (b.position - a.position) || (BigInt(b.id) > BigInt(a.id) ? 1 : -1);
  // Discord applies position updates in list order. The Setup bot's own
  // managed role has to end up at the very top first, otherwise moving the
  // custom roles above it fails with "Missing Permissions" (50013).
  const managed = others.filter(r => r.managed).sort((a, b) => {
    const own = r => (ownBotId && String(r.tags?.botId || '') === String(ownBotId) ? 0 : 1);
    if (own(a) !== own(b)) return own(a) - own(b);
    return BigInt(a.id) < BigInt(b.id) ? -1 : 1;
  });
  const rest = others.filter(r => !r.managed).sort(byPos);
  const ordered = [...managed, ...custom, ...rest];
  const total = ordered.length;
  const payload = ordered.map((r, i) => ({ role: r.id, position: total - i }));
  if (ordered.every((r, i) => r.position === total - i && (i === 0 || ordered[i - 1].position > r.position))) return false;
  await guild.roles.setPositions(payload);
  result.rolesReordered = true;
  return true;
}

/**
 * Orders categories top-to-bottom exactly as planned (INFO, COMMUNITY,
 * UPDATES, TICKETS, VOICE, STAFF), each category's channels exactly in plan
 * order, and appends any extra categories/channels after the planned ones.
 * Discord positions grow from top to bottom; sending one PATCH avoids extra
 * edits. Freshly fetched channels are used so newly created ones are included.
 */
async function alignChannelPositions(guild, plan, result, catById, channelById) {
  let fresh;
  try {
    fresh = await guild.channels.fetch();
    if (!fresh || typeof fresh.values !== 'function') fresh = guild.channels.cache;
  } catch {
    fresh = guild.channels.cache;
  }
  const all = [...fresh.values()].filter(Boolean);
  const categoryType = ChannelType.GuildCategory;
  const plannedCatIds = new Set(catById.values());
  const plannedChannelIds = new Set(channelById.values());
  const byPos = (a, b) => (Number(a.rawPosition ?? a.position ?? 0) - Number(b.rawPosition ?? b.position ?? 0))
    || (BigInt(a.id) > BigInt(b.id) ? 1 : -1);

  const payload = [];
  const extraCats = all.filter(c => c.type === categoryType && !plannedCatIds.has(c.id)).sort(byPos);
  let catPos = 0;
  for (const def of plan.categories) {
    const id = catById.get(def.key);
    if (id) payload.push({ channel: id, position: catPos++ });
  }
  for (const cat of extraCats) payload.push({ channel: cat.id, position: catPos++ });

  // Planned channels grouped by their category, in plan order.
  for (const def of plan.categories) {
    const catId = catById.get(def.key);
    if (!catId) continue;
    let pos = 0;
    for (const chDef of plan.channels) {
      if (chDef.category !== def.key) continue;
      const id = channelById.get(chDef.key);
      if (id) payload.push({ channel: id, position: pos++ });
    }
    const extras = all
      .filter(c => c.type !== categoryType && c.parentId === catId && !plannedChannelIds.has(c.id))
      .sort(byPos);
    for (const c of extras) payload.push({ channel: c.id, position: pos++ });
  }
  // Extra categories (created outside the plan) keep plan-independent order.
  for (const cat of extraCats) {
    let pos = 0;
    for (const c of all.filter(c => c.type !== categoryType && c.parentId === cat.id).sort(byPos)) {
      payload.push({ channel: c.id, position: pos++ });
    }
  }
  // Channels without a category are appended after the planned categories.
  let orphanPos = catPos;
  for (const c of all.filter(c => c.type !== categoryType && !c.parentId).sort(byPos)) {
    payload.push({ channel: c.id, position: orphanPos++ });
  }
  if (!payload.length) return false;

  const current = new Map(all.map(c => [c.id, Number(c.position ?? c.rawPosition ?? 0)]));
  const already = payload.every(p => current.get(p.channel) === p.position);
  if (already) return false;

  if (typeof guild.channels.setPositions !== 'function') return false;
  try {
    await guild.channels.setPositions(payload.map(p => ({ channel: p.channel, position: p.position })));
    result.channelsReordered = true;
    return true;
  } catch (e) {
    result.warnings.push(`channel positions: ${errText(e)}`);
    return false;
  }
}

/**
 * @param {import('discord.js').Guild} guild
 * @param {ReturnType<import('./plan.js').buildPlan>} plan
 * @param {{ onProgress?: (info: {text: string, done: number, total: number}) => void, botIds?: string[] }} opts
 */
export async function applyPlan(guild, plan, { onProgress, botIds = [] } = {}) {
  const reason = 'KRYNEX /setup';
  const result = {
    guildId: guild.id,
    rolesCreated: [],
    rolesUpdated: [],
    rolesExisting: [],
    rolesReordered: false,
    categoriesCreated: [],
    categoriesExisting: [],
    categoriesAdopted: [],
    channelsCreated: [],
    channelsAdopted: [],
    channelsUpdated: [],
    channelsReordered: false,
    botsAssigned: [],
    channelIds: {},
    roleIds: {},
    warnings: [],
    errors: []
  };

  const total = plan.roles.length + plan.categories.length + plan.channels.length;
  let done = 0;
  const report = text => {
    done++;
    try { onProgress?.({ text, done, total }); } catch { /* ignore */ }
  };

  // A fresh snapshot avoids acting on a stale gateway cache.
  await guild.fetch();
  await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);

  // ── 1. roles ─────────────────────────────────────────────────────────
  const roleMap = new Map([['@everyone', guild.roles.everyone]]);
  if (guild.roles.everyone?.id) result.roleIds['@everyone'] = guild.roles.everyone.id;
  for (const def of plan.roles) {
    const existing = guild.roles.cache.find(r => !r.managed && lookupKey(r.name) === lower(def.name));
    if (existing) {
      roleMap.set(def.name, existing);
      result.rolesExisting.push(def.name);
      result.roleIds[def.name] = existing.id;
      const desiredName = def.displayName || def.name;
      const desiredPerms = new PermissionsBitField(def.permissions);
      const needsEdit = existing.name !== desiredName
        || (typeof existing.color === 'number' && existing.color !== def.color)
        || (typeof existing.hoist === 'boolean' && existing.hoist !== !!def.hoist)
        || (typeof existing.mentionable === 'boolean' && existing.mentionable !== !!def.mentionable)
        || (existing.permissions && existing.permissions.bitfield !== undefined
          && BigInt(existing.permissions.bitfield) !== desiredPerms.bitfield);
      if (needsEdit) {
        try {
          const patch = { name: desiredName, colors: { primaryColor: def.color }, hoist: !!def.hoist, mentionable: !!def.mentionable, permissions: def.permissions };
          await existing.edit(patch);
          result.rolesUpdated.push(def.name);
          report(`Role ${desiredName} updated`);
        } catch (e) {
          result.warnings.push(`role ${desiredName}: ${errText(e)}`);
          report(`Role ${def.name} already exists`);
        }
      } else {
        report(`Role ${desiredName} already exists`);
      }
      continue;
    }
    try {
      const role = await guild.roles.create({
        name: def.displayName || def.name,
        colors: { primaryColor: def.color },
        hoist: !!def.hoist,
        mentionable: !!def.mentionable,
        permissions: def.permissions,
        reason
      });
      roleMap.set(def.name, role);
      result.rolesCreated.push(def.name);
      result.roleIds[def.name] = role.id;
      report(`Creating role ${def.displayName || def.name}`);
    } catch (e) {
      result.errors.push(`role ${def.name}: ${errText(e)}`);
      report(`Could not create role ${def.name}`);
    }
  }

  if (Object.keys(result.roleIds).length) {
    try {
      await alignRolePositions(guild, plan, result);
    } catch (e) {
      result.warnings.push(`role hierarchy: ${errText(e)}`);
    }
  }

  // ── 2. categories ────────────────────────────────────────────────────
  const catByKey = new Map();
  const catById = new Map();
  const categoryType = ChannelType.GuildCategory;
  for (const def of plan.categories) {
    const targetName = def.name;
    let existing = guild.channels.cache.find(c => c.type === categoryType && lookupKey(c.name) === lookupKey(targetName));
    try {
      let adoptedNow = false;
      if (!existing) {
        const candidate = await adoptDefaultCategory(guild, def);
        if (candidate) {
          existing = candidate;
          adoptedNow = true;
          result.categoriesAdopted.push(`${candidate.name} → ${targetName}`);
        }
      }
      if (!existing) {
        const raw = rawOverwrites(def.overwrites, result.roleIds, guild.id);
        const category = await guild.channels.create({
          name: targetName,
          type: categoryType,
          permissionOverwrites: raw,
          reason
        });
        cachePut(guild, category);
        catByKey.set(def.key, category.id);
        catById.set(def.key, category.id);
        result.categoriesCreated.push(plainName(targetName));
        result.channelIds[`cat:${def.key}`] = category.id;
        report(`Creating category ${targetName}`);
        continue;
      }

      catByKey.set(def.key, existing.id);
      catById.set(def.key, existing.id);
      result.channelIds[`cat:${def.key}`] = existing.id;
      if (!adoptedNow) result.categoriesExisting.push(plainName(targetName));

      const patch = {};
      if (existing.name !== targetName) patch.name = targetName;
      const raw = rawOverwrites(def.overwrites, result.roleIds, guild.id);
      if (!overwritesMatch(existing, raw)) patch.permissionOverwrites = raw;
      if (Object.keys(patch).length && typeof existing.edit === 'function') {
        const updated = await existing.edit(patch);
        if (updated && updated.permissionOverwrites) existing.permissionOverwrites = updated.permissionOverwrites;
        report(`Category ${targetName} updated`);
      } else {
        report(`Category ${targetName} ready`);
      }
    } catch (e) {
      result.errors.push(`category ${def.name}: ${errText(e)}`);
      report(`Could not set up category ${targetName}`);
    }
  }

  // ── 3. channels ──────────────────────────────────────────────────────
  const channelById = new Map();
  for (const def of plan.channels) {
    const parentId = catByKey.get(def.category);
    const channelType = def.type;
    const targetName = def.name;
    const parentObj = parentId && guild.channels.cache.get(parentId);
    let existing = guild.channels.cache.find(c => c.type !== categoryType
      && c.type === channelType
      && lookupKey(c.name) === lookupKey(targetName));
    // Adopt untouched default #general inside an adopted default category when present.
    if (!existing && channelType === ChannelType.GuildText && lookupKey(targetName) === 'general') {
      existing = guild.channels.cache.find(c => c.type === channelType
        && GENERIC_CHANNEL_NAMES.includes(lookupKey(c.name)));
      if (existing) result.channelsAdopted.push(`#${existing.name} → #${targetName}`);
    }
    if (existing) {
      result.channelIds[def.key] = existing.id;
      channelById.set(def.key, existing.id);
      const patch = {};
      if (existing.name !== targetName) patch.name = targetName;
      if (parentId && existing.parentId !== parentId) patch.parent = parentId;
      if (channelType === ChannelType.GuildText) {
        if (typeof def.topic === 'string' && existing.topic !== def.topic) patch.topic = def.topic;
        if (typeof def.rateLimitPerUser === 'number' && existing.rateLimitPerUser !== def.rateLimitPerUser) patch.rateLimitPerUser = def.rateLimitPerUser;
      }
      if (channelType === ChannelType.GuildVoice && typeof def.userLimit === 'number' && existing.userLimit !== def.userLimit) {
        patch.userLimit = def.userLimit;
      }
      const raw = rawOverwrites(def.overwrites, result.roleIds, guild.id);
      if (!overwritesMatch(existing, raw)) patch.permissionOverwrites = raw;
      if (Object.keys(patch).length && typeof existing.edit === 'function') {
        try {
          const updated = await existing.edit(patch);
          if (updated && updated.permissionOverwrites) existing.permissionOverwrites = updated.permissionOverwrites;
          result.channelsUpdated.push(plainName(targetName));
          report(`Channel ${targetName} updated`);
        } catch (e) {
          result.errors.push(`channel ${def.name}: ${errText(e)}`);
          report(`Could not update channel ${targetName}`);
        }
      } else {
        report(`Channel ${targetName} ready`);
      }
      continue;
    }

    try {
      const options = {
        name: targetName,
        type: channelType,
        permissionOverwrites: rawOverwrites(def.overwrites, result.roleIds, guild.id),
        reason
      };
      if (parentId) options.parent = parentId;
      else if (parentObj) options.parent = parentObj.id;
      if (typeof def.topic === 'string') options.topic = def.topic;
      if (typeof def.rateLimitPerUser === 'number' && channelType === ChannelType.GuildText) options.rateLimitPerUser = def.rateLimitPerUser;
      if (typeof def.userLimit === 'number') options.userLimit = def.userLimit;
      const channel = await guild.channels.create(options);
      cachePut(guild, channel);
      result.channelsCreated.push(plainName(targetName));
      result.channelIds[def.key] = channel.id;
      channelById.set(def.key, channel.id);
      report(`Creating channel ${targetName}`);
    } catch (e) {
      result.errors.push(`channel ${def.name}: ${errText(e)}`);
      report(`Could not create channel ${targetName}`);
    }
  }

  // ── 3b. position categories + channels exactly as planned ─────────────
  try {
    await alignChannelPositions(guild, plan, result, catById, channelById);
  } catch (e) {
    result.warnings.push(`channel positions: ${errText(e)}`);
  }

  // ── 4. give the announcement bots their Bots role ───────────────────
  const botsRoleId = result.roleIds['Bots'];
  if (botsRoleId) {
    for (const id of botIds) {
      if (!id || !/^\d{15,25}$/.test(String(id))) continue;
      try {
        const member = await guild.members.fetch(String(id));
        if (member && member.roles && !member.roles.cache.has(botsRoleId)) {
          await member.roles.add(botsRoleId, reason);
          result.botsAssigned.push(`${member.user.username} (${id})`);
        }
      } catch (e) {
        result.warnings.push(`bot role ${id}: ${errText(e)}`);
      }
    }
  }

  return result;
}
