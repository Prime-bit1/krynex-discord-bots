/**
 * Shared knowledge about the KRYNEX website and signed release files.
 * The bots never need the private signing key: they only read the public,
 * signed manifest so their posts match the exact bytes KRYNEX will accept.
 */
import { env } from './env.js';

export function siteUrl() {
  return env('KRYNEX_SITE_URL', 'https://prime-bit1.github.io/krynex/').replace(/\/+$/, '') + '/';
}

export function manifestUrl() {
  return env('KRYNEX_MANIFEST_URL', siteUrl() + 'manifest.json');
}

export function loaderUrl() {
  return env('KRYNEX_LOADER_URL', siteUrl() + 'downloads/KrynexLoader.exe');
}

export function shortVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? `${m[1]}.${m[2]}` : String(v || '').trim();
}

/** Product labels always read V2.3.1 (leading V, never lowercase). */
export function versionLabel(v) {
  const clean = String(v || '').trim().replace(/^v/i, '');
  return clean ? 'V' + clean : '';
}

/** Basic structural validation (the bot does not verify RSA — KRYNEX/Loader do). */
export function looksLikeManifest(m) {
  return !!m && typeof m === 'object' &&
    typeof m.version === 'string' && /^\d+(\.\d+){1,3}/.test(m.version) &&
    typeof m.url === 'string' && /^https:\/\//i.test(m.url) &&
    typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(m.sha256) &&
    typeof m.signature === 'string' && m.signature.length > 40;
}

export function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 4); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}
