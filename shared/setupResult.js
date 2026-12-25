/**
 * Shared hand-off written by the Setup bot after /setup finishes and read by
 * the Update Feed and Roblox Watch bots. That is how the three independent
 * bots stay connected without sharing a token.
 */
import { dataPath, env } from './env.js';
import { JsonStore } from './state.js';

export function setupResultFile() {
  return dataPath('setup-result.json');
}

export function loadSetupResult() {
  try {
    const store = new JsonStore(setupResultFile(), {});
    const data = store.data || {};
    if (!data.guildId) return null;
    return data;
  } catch {
    return null;
  }
}

export function saveSetupResult(patch) {
  const store = new JsonStore(setupResultFile(), {});
  const next = {
    ...store.data,
    ...patch,
    channels: { ...(store.data.channels || {}), ...(patch.channels || {}) },
    roles: { ...(store.data.roles || {}), ...(patch.roles || {}) },
    updatedAt: new Date().toISOString()
  };
  store.data = next;
  store.flush();
  return next;
}

/**
 * Resolve the channel for a bot: explicit env var wins, then the channel
 * saved by the Setup bot. Returns { id, guildId, source, roleId } or null.
 */
export function resolveChannel(envName, setupChannelKey, envRoleName, setupRoleName) {
  const direct = env(envName, '');
  const setup = loadSetupResult();
  if (direct && /^\d{10,25}$/.test(direct)) {
    return {
      id: direct,
      guildId: env('DISCORD_GUILD_ID', setup?.guildId || ''),
      roleId: env(envRoleName, setup?.roles?.[setupRoleName] || ''),
      source: 'env'
    };
  }
  const id = setup?.channels?.[setupChannelKey];
  if (id && /^\d{10,25}$/.test(String(id))) {
    return {
      id: String(id),
      guildId: env('DISCORD_GUILD_ID', setup?.guildId || ''),
      roleId: env(envRoleName, setup?.roles?.[setupRoleName] || ''),
      source: 'setup'
    };
  }
  return null;
}
