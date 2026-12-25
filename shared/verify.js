/**
 * RSA-3072 signature verification for KRYNEX release manifests.
 *
 * The update bot only announces builds whose manifest matches the KRYNEX
 * publisher public key — the exact same key compiled into KRYNEX and KRYNEX
 * Loader. If a manifest is tampered with in transit or on the CDN, the bot
 * refuses to post it. The canonical payload is written by publish.ps1:
 *
 *   krynex-update-v1\n<version>\n<publishedAt>\n<url>\n<sha256>\n<notes joined by \n>
 */
import crypto from 'node:crypto';

// publisher/public-key.xml converted to SPKI PEM. Keep this in sync when the
// signing key is rotated (the bots must be redeployed after a rotation).
export const KRYNEX_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA0EFSCExjKUZvkEagwmh6
8Hr3lmiepNm8fTT5ZtUa8Y9tcaxIZOejeVQ51rJaOn44PXanIUA4cT5+qRyb5COg
Volya8rVa9LCpa18iDVviL6pHau7PoPqQqMbLl9aHiCxUk7mYBDRG6eS6hhE4pYv
CCwH2tbu7BjM12c9dQNUHj3pWqJXkA0YxY9mAKsL0A0TZykLhDOuIadctmYW1XKy
+Qs4NMK+eu0Tzu3zh863fpof4/2T+7OIinDkdxHILX6k4CJIN3K14KJcWCnSYPOt
jQJSZx7qmxlNe9O1OJzMr6oQaXEq4uefWMNt3/bOP7t7NFmPFc0GUrr3guKjgSQS
rRJbN84hSHRkKvmFqIZgxFrJeOxiZ0b6H/cAQghCQqHXizHLG8WQQdA7auc+oAz7
X2klj0dtnkiQmx/9PKzXp+tKUdgrYr4SJS5tcNyw410RkjEQsYCNyhGEWKj/bNM7
nRGG6jnLj+3SjXOaTRSF4UUgYPx/0cQZM0Btf/8LfmudAgMBAAE=
-----END PUBLIC KEY-----`;

export function canonicalPayload(man) {
  const notes = Array.isArray(man.notes) ? man.notes.map(n => String(n)) : [];
  return `krynex-update-v1\n${man.version}\n${man.publishedAt}\n${man.url}\n${man.sha256}\n${notes.join('\n')}`;
}

export function verifyManifestSignature(man, publicKeyPem = KRYNEX_PUBLIC_KEY_PEM) {
  try {
    if (!man || typeof man.signature !== 'string' || !man.signature.trim()) return false;
    if (typeof man.version !== 'string' || typeof man.publishedAt !== 'string') return false;
    if (typeof man.url !== 'string' || typeof man.sha256 !== 'string') return false;
    if (!Array.isArray(man.notes)) return false;
    const sig = Buffer.from(man.signature, 'base64');
    if (sig.length < 64) return false;
    const key = crypto.createPublicKey(publicKeyPem);
    return crypto.verify('sha256', Buffer.from(canonicalPayload(man), 'utf8'), key, sig);
  } catch {
    return false;
  }
}
