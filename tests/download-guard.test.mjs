import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'krynex-download-guard-'));
process.env.KRYNEX_BOT_DATA_DIR = tmp;

const { isBlockedAttachment, blockedAttachments, downloadGuardStats, BLOCKED_EXTENSIONS } = await import('../setup-bot/download-guard.js');

test('loader and archive attachments are blocked', () => {
  for (const name of ['KrynexLoader.exe', 'KRYNEX-V2.3.4.exe', 'setup.msi', 'tool.zip', 'bundle.rar', 'script.ps1', 'package.7z', 'install.apk']) {
    assert.equal(isBlockedAttachment({ name, contentType: 'application/octet-stream' }), true, name);
  }
  assert.equal(isBlockedAttachment({ name: 'KrynexLoader', contentType: 'application/x-msdownload' }), true);
  assert.equal(isBlockedAttachment({ name: 'release.bin', contentType: 'application/octet-stream' }), true);
});

test('normal images, text and harmless JSON files are allowed', () => {
  for (const att of [
    { name: 'screenshot.png', contentType: 'image/png' },
    { name: 'clip.mp4', contentType: 'video/mp4' },
    { name: 'notes.txt', contentType: 'text/plain' },
    { name: 'product.json', contentType: 'application/json' },
    { name: 'banner.gif', contentType: 'image/gif' }
  ]) assert.equal(isBlockedAttachment(att), false, att.name + ' ' + att.contentType);
  assert.equal(isBlockedAttachment(null), false);
});

test('collector returns only blocked attachments and stats start clean', () => {
  const files = new Map([
    ['a', { name: 'photo.jpg', contentType: 'image/jpeg' }],
    ['b', { name: 'KrynexLoader.exe', contentType: 'application/octet-stream' }],
    ['c', { name: 'more.zip', contentType: 'application/zip' }]
  ]);
  const blocked = blockedAttachments({ attachments: files });
  assert.deepEqual(blocked.map(f => f.name), ['KrynexLoader.exe', 'more.zip']);
  assert.equal(blockedAttachments({ attachments: new Map() }).length, 0);
  assert.equal(BLOCKED_EXTENSIONS.test('x.EXE'), true);
  assert.deepEqual(downloadGuardStats(), { flagged: 0, recent: 0 });
});
