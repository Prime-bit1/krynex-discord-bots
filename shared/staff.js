/**
 * Role-based access helpers for the KRYNEX bots.
 *
 * Only the server owner, Administrators, and members holding the Founder or
 * Admin role may run owner-level commands. Moderator and Support stay staff
 * for the everyday moderation toolkit.
 */
import { PermissionFlagsBits } from 'discord.js';
import { loadSetupResult } from './setupResult.js';
import { matchKey } from '../setup-bot/plan.js';

export const OWNER_ROLE_NAMES = ['Founder', 'Admin'];
export const STAFF_ROLE_NAMES = ['Founder', 'Admin', 'Moderator', 'Support'];

const norm = name => String(name || '').trim().toLowerCase();

export function findRole(guild, name) {
  if (!guild) return null;
  const id = loadSetupResult()?.roles?.[name];
  if (id && guild.roles?.cache?.get(id)) return guild.roles.cache.get(id);
  const want = norm(name);
  const list = guild.roles?.cache ? [...guild.roles.cache.values()] : [];
  return list.find(r => norm(matchKey(r.name)) === want) || null;
}

export function hasAnyRole(member, guild, names) {
  if (!member || !guild) return false;
  const ids = new Set(names.map(n => findRole(guild, n)?.id).filter(Boolean));
  if (!ids.size) return false;
  const cache = member.roles?.cache;
  if (cache) return cache.some(r => ids.has(r.id || r));
  const raw = Array.isArray(member.roles) ? member.roles : [];
  return raw.some(id => ids.has(typeof id === 'string' ? id : id?.id));
}

export function isFounderOrAdmin(member, guild) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  if (guild.ownerId && guild.ownerId === member.user?.id) return true;
  return hasAnyRole(member, guild, OWNER_ROLE_NAMES);
}

export function isKrynexStaff(member, guild) {
  if (!member || !guild) return false;
  if (isFounderOrAdmin(member, guild)) return true;
  return hasAnyRole(member, guild, STAFF_ROLE_NAMES);
}
