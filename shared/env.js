/**
 * Tiny zero-dependency .env loader + typed readers for the KRYNEX bots.
 * Each bot is independent: run it with its own token / channel env vars.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHARED_DIR = path.dirname(fileURLToPath(import.meta.url));
export const BOTS_ROOT = path.resolve(SHARED_DIR, '..');

export function loadEnv() {
  for (const name of ['.env', '.env.local']) {
    const file = path.join(BOTS_ROOT, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
}

export function env(name, fallback = '') {
  const v = process.env[name];
  if (v === undefined || v === null) return fallback;
  const t = String(v).trim();
  return t === '' ? fallback : t;
}

export function envInt(name, fallback) {
  const t = env(name, '');
  if (!t) return fallback;
  const n = Number(t);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

export function envBool(name, fallback = false) {
  const t = env(name, '').toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(t)) return true;
  if (['0', 'false', 'no', 'off'].includes(t)) return false;
  return fallback;
}

export function envList(name) {
  return env(name, '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

export function dataPath(...parts) {
  const dir = path.resolve(BOTS_ROOT, env('KRYNEX_BOT_DATA_DIR', 'data'));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, ...parts);
}

export function makeLogger(tag) {
  const debugOn = envBool('BOT_DEBUG', false) || envBool('DEBUG', false);
  const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
  const fmt = args => args.map(a => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  return {
    info: (...a) => console.log(`[${stamp()}] [${tag}] ${fmt(a)}`),
    warn: (...a) => console.warn(`[${stamp()}] [${tag}] WARN ${fmt(a)}`),
    error: (...a) => console.error(`[${stamp()}] [${tag}] ERROR ${fmt(a)}`),
    debug: (...a) => { if (debugOn) console.log(`[${stamp()}] [${tag}] debug ${fmt(a)}`); }
  };
}
