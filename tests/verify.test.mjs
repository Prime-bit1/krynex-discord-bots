import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalPayload, verifyManifestSignature, KRYNEX_PUBLIC_KEY_PEM } from '../shared/verify.js';
import { looksLikeManifest, compareVersions, shortVersion, loaderUrl, manifestUrl, siteUrl } from '../shared/manifest.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const liveManifestPath = path.join(root, 'site', 'manifest.json');

test('canonical payload + RSA signature roundtrip with a fresh key', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const man = {
    schema: 2,
    version: '9.8.7',
    publishedAt: '2026-12-23T22:00:00Z',
    url: 'https://example.test/releases/Krynex-9.8.7.exe?sha256=abc',
    size: 1234,
    sha256: 'a'.repeat(64),
    notes: ['First line', 'Second line']
  };
  man.signature = crypto.sign('sha256', Buffer.from(canonicalPayload(man), 'utf8'), privateKey).toString('base64');
  assert.equal(verifyManifestSignature(man, pem), true);
  assert.equal(verifyManifestSignature({ ...man, version: '9.8.8' }, pem), false);
  assert.equal(verifyManifestSignature({ ...man, notes: ['First line', 'Tampered'] }, pem), false);
  assert.equal(verifyManifestSignature({ ...man, signature: '' }, pem), false);
  assert.equal(verifyManifestSignature(man, KRYNEX_PUBLIC_KEY_PEM), false);
});

test('bundled publisher key verifies the repository manifest.json', () => {
  const raw = fs.readFileSync(liveManifestPath, 'utf8').replace(/^\uFEFF/, '');
  const man = JSON.parse(raw);
  assert.equal(looksLikeManifest(man), true);
  assert.equal(verifyManifestSignature(man), true, 'site/manifest.json must match shared/verify.js public key');
  assert.match(man.version, /^\d+\.\d+\.\d+/);
  assert.equal(man.signature.length > 300, true);
  // Any edit to signed fields must invalidate the signature.
  assert.equal(verifyManifestSignature({ ...man, url: man.url + 'x' }), false);
});

test('version comparison and helpers', () => {
  assert.equal(compareVersions('2.3.1', '2.3.0'), 1);
  assert.equal(compareVersions('2.3.0', '2.3'), 0);
  assert.equal(compareVersions('v2.10.0', '2.9.9'), 1);
  assert.equal(compareVersions('2.3.0', '2.3.1'), -1);
  assert.equal(shortVersion('2.3.1'), '2.3');
  assert.equal(shortVersion('v2.3'), '2.3');
  assert.equal(siteUrl().endsWith('/'), true);
  assert.equal(manifestUrl().startsWith('https://'), true);
  assert.equal(loaderUrl().includes('KrynexLoader.exe'), true);
  assert.equal(looksLikeManifest({}), false);
});
