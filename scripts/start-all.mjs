/**
 * Optional convenience runner: starts all three bots as child processes with
 * prefixed output and restarts any that exit unexpectedly (with backoff).
 * The bots stay independent — you can also run them in separate terminals or
 * on separate machines.
 *
 * For 24/7 operation use scripts/install-persistent.ps1 (Windows Scheduled
 * Task with hidden background run, reboot/logon autostart and restart-on-fail).
 * This runner also appends everything to data/logs/bots.log and rotates it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bots = [
  { name: 'setup-bot', entry: 'setup-bot/index.js', color: 35 },
  { name: 'update-bot', entry: 'update-bot/index.js', color: 36 },
  { name: 'roblox-bot', entry: 'roblox-bot/index.js', color: 32 }
];
const running = new Map();
let stopping = false;

// ── persistent log (survives terminal close / Task Scheduler) ───────────
const logDir = path.join(root, 'data', 'logs');
let logFile = path.join(logDir, 'bots.log');
try {
  fs.mkdirSync(logDir, { recursive: true });
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5 * 1024 * 1024) {
    try { fs.renameSync(logFile, path.join(logDir, 'bots.1.log')); } catch { /* ignore */ }
  }
} catch { /* logging is best effort */ }

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function emit(line) {
  if (process.stdout.isTTY) { try { process.stdout.write(line); } catch { /* detached stdout */ } }
  try { fs.appendFileSync(logFile, line, 'utf8'); } catch { /* disk full / read-only */ }
}

function log(name, msg) {
  emit(`[${stamp()}] [${name}] ${msg}\n`);
}

function formatChunk(data) {
  return String(data).split(/\r?\n/).filter(Boolean).join('\n');
}

function start(bot, attempt = 0) {
  const startedAt = Date.now();
  const child = spawn(process.execPath, [path.join(root, bot.entry)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    windowsHide: true
  });
  running.set(bot.name, child);
  child.stdout.on('data', d => emit(`[${bot.name}] ${formatChunk(d)}\n`));
  child.stderr.on('data', d => emit(`[${bot.name}] ${formatChunk(d)}\n`));
  child.on('error', err => log(bot.name, `spawn error: ${err && err.message ? err.message : err}`));
  child.on('exit', (code, signal) => {
    running.delete(bot.name);
    if (stopping) return;
    // A child that ran cleanly for a minute resets the backoff, so an
    // occasional crash hours apart restarts in ~2.5s instead of 60s.
    const stable = Date.now() - startedAt > 60_000;
    const nextAttempt = stable ? 0 : attempt;
    const delay = Math.min(60000, 2500 * Math.pow(2, Math.min(nextAttempt, 5)));
    log(bot.name, `exited (code=${code}, signal=${signal || 'none'}) — restarting in ${Math.round(delay / 1000)}s`);
    const t = setTimeout(() => start(bot, nextAttempt + 1), delay);
    if (typeof t.unref === 'function') { /* keep ref: timer must hold the runner alive */ }
  });
  log(bot.name, `started (pid ${child.pid})`);
}

for (const bot of bots) start(bot);
log('runner', `all three bots launched (pid ${process.pid}) — Ctrl+C stops them`);

// A bug inside the runner itself must not take the bots down permanently.
process.on('uncaughtException', e => log('runner', `uncaughtException: ${e && e.stack ? e.stack : e}`));
process.on('unhandledRejection', e => log('runner', `unhandledRejection: ${e && e.stack ? e.stack : e}`));

function stopAll(signal) {
  if (stopping) return;
  stopping = true;
  log('runner', `${signal} — stopping bots`);
  for (const child of running.values()) {
    try { child.kill(signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM'); } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(0), 1500);
  setTimeout(() => { for (const child of running.values()) { try { child.kill(); } catch { /* ignore */ } } process.exit(0); }, 4000).unref();
}
process.on('SIGINT', () => stopAll('SIGINT'));
process.on('SIGTERM', () => stopAll('SIGTERM'));
