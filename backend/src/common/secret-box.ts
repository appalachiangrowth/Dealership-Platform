import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';

/**
 * Secrets kept in the database (Facebook proxy logins, the Marketplace AI key) are stored encrypted with AES-256-GCM:
 *   "enc:v1:" + base64(iv 12 bytes · auth tag 16 bytes · ciphertext)
 * The key comes from APP_ENCRYPTION_KEY (recommended: its own long random value), or JWT_SECRET when that is not set.
 * Values saved before encryption existed (plain text) are still read as they are, and are encrypted the next time they
 * are saved — nothing has to be migrated by hand.
 *
 * Changing APP_ENCRYPTION_KEY (or JWT_SECRET while APP_ENCRYPTION_KEY is unset) makes the stored secrets unreadable:
 * they then read as "" and have to be entered again.
 */
const PREFIX = 'enc:v1:';
const log = new Logger('SecretBox');
let warned = false;

function key(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY || process.env.JWT_SECRET || 'dev-only-secret-change-me-please';
  if (!process.env.APP_ENCRYPTION_KEY && !warned) {
    warned = true;
    log.warn('APP_ENCRYPTION_KEY is not set: stored secrets are encrypted with a key derived from JWT_SECRET. Set APP_ENCRYPTION_KEY (openssl rand -hex 32) before rotating JWT_SECRET.');
  }
  return createHash('sha256').update(`dealer-platform/secret-box/${raw}`).digest();
}

export const isEncrypted = (v: unknown): boolean => typeof v === 'string' && v.startsWith(PREFIX);

/** plain text → "enc:v1:…" ("" stays "", an already encrypted value is kept as it is) */
export function encryptSecret(plain: string): string {
  const v = String(plain ?? '');
  if (!v || isEncrypted(v)) return v;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

/** "enc:v1:…" → plain text; a value saved before encryption (plain text) is returned unchanged; unreadable → "" */
export function decryptSecret(stored: unknown): string {
  const v = String(stored ?? '');
  if (!isEncrypted(v)) return v;
  try {
    const buf = Buffer.from(v.slice(PREFIX.length), 'base64');
    const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
  } catch {
    log.error('A stored secret could not be decrypted (APP_ENCRYPTION_KEY / JWT_SECRET changed?). It has to be entered again.');
    return '';
  }
}
