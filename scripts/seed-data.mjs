/**
 * Cloud bootstrap: copy read-only seed data (channel/role IDs and the last
 * announced versions) into the writable data directory on first boot.
 *
 * Hosts with an ephemeral filesystem start with an empty data folder after
 * every redeploy; the Setup bot's hand-off and the feed baselines must not
 * disappear there. Existing files are never overwritten, so persistent hosts
 * keep their live state and counters.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BOTS_ROOT, dataPath, makeLogger } from '../shared/env.js';

const log = makeLogger('seed');
const SEED_DIR = path.join(BOTS_ROOT, 'config', 'seed-data');
const FILES = ['setup-result.json', 'update-bot-state.json', 'roblox-bot-state.json', 'protector-state.json'];

export function seedDataDir() {
  const copied = [];
  for (const name of FILES) {
    const src = path.join(SEED_DIR, name);
    if (!fs.existsSync(src)) continue;
    const target = dataPath(name);
    if (fs.existsSync(target)) continue;
    try {
      fs.copyFileSync(src, target);
      copied.push(name);
    } catch (e) {
      log.warn(`could not seed ${name}:`, e?.message || e);
    }
  }
  if (copied.length) log.info('seeded initial data:', copied.join(', '));
  return copied;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  console.log('seeded:', seedDataDir().join(', ') || 'nothing (files already exist)');
}
