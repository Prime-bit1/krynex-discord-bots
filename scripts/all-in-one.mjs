/**
 * Single-process 24/7 entry for free hosts with a 256 MB limit
 * (for example Bot-Hosting.net's free plan, which gives one deployment).
 *
 * All three bots keep their own gateway client, token, commands and state,
 * but share one Node.js process and one copy of discord.js so the deployment
 * fits in the free memory pool. The separate `scripts/start-all.mjs` runner
 * stays the choice for dedicated machines / multi-process setups.
 *
 * Entry file on the host: scripts/all-in-one.mjs
 */
import { loadEnv, makeLogger } from '../shared/env.js';
import { seedDataDir } from './seed-data.mjs';

loadEnv();
const log = makeLogger('all-in-one');
log.info('starting KRYNEX Setup + Update Feed + Roblox Watch in one process');
seedDataDir();

process.on('unhandledRejection', e => log.error('unhandledRejection:', e));
process.on('uncaughtException', e => log.error('uncaughtException:', e));

await import('../setup-bot/index.js');
await import('../update-bot/index.js');
await import('../roblox-bot/index.js');

log.info('all three bot modules loaded');
