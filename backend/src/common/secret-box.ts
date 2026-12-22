import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';

/**
 * Secrets kept in the database (Facebook proxy logins, the Marketplace AI key) are stored encrypted with AES-256-GCM:
 *   "enc:v1:" + base64(iv 12 bytes · auth tag 16 bytes · ciphertext)
 *
 * The key comes from APP_ENCRYPTION_KEY (its own long random value: `openssl rand -hex 32`). There is NO built-in
 * fallback key any more:
 *  - production (NODE_ENV=production): APP_ENCRYPTION_KEY is required — assertSecretKey() stops the backend at
 *    startup without it, so secrets are never encrypted with a guessable key;
 *  - development / local testing: JWT_SECRET is used when APP_ENCRYPTION_KEY is not set (with a warning); with neither,
 *    saving or reading a secret fails loudly.
 *
 * Values encrypted earlier with the key derived from JWT_SECRET (before APP_ENCRYPTION_KEY was set) are still read:
 * decryption tries APP_ENCRYPTION_KEY first, then that legacy key. They are re-encrypted with APP_ENCRYPTION_KEY the
 * next time they are saved. Plain-text values from before encryption existed are still read as they are.
 * A value that none of the keys can open reads as "" — callers must treat a stored value that reads as "" as
 * unreadable (FB Poster refuses to start Chrome then, it never falls back to the server's own address).
 */
const PREFIX = 'enc:v1:';
const log = new Logger('SecretBox');
let warned = false;

const derive = (raw: string) => createHash('sha256').update(`dealer-platform/secret-box/${raw}`).digest();
const isProduction = () => process.env.NODE_ENV === 'production';

/**
 * Startup check (called when FB Poster starts): production without APP_ENCRYPTION_KEY throws, which stops the
 * backend with a clear message instead of running with a weak or missing key.
 */
export function assertSecretKey(): void {
  const k = String(process.env.APP_ENCRYPTION_KEY || '');
  if (isProduction() && !k) {
    throw new Error('APP_ENCRYPTION_KEY is not set. Add a long random value to backend/.env (openssl rand -hex 32) and restart. Secrets saved before are still read with the old key.');
  }
  if (k && k.length < 32) log.warn('APP_ENCRYPTION_KEY is shorter than 32 characters: use `openssl rand -hex 32`.');
}

/** the key new values are encrypted with */
function key(): Buffer {
  const app = process.env.APP_ENCRYPTION_KEY;
  if (app) return derive(app);
  if (isProduction()) throw new Error('APP_ENCRYPTION_KEY is not set (required in production).');
  const jwt = process.env.JWT_SECRET;
  if (!jwt) throw new Error('No encryption key: set APP_ENCRYPTION_KEY (or JWT_SECRET for local testing).');
  if (!warned) {
    warned = true;
    log.warn('APP_ENCRYPTION_KEY is not set: secrets are encrypted with a key derived from JWT_SECRET (development only).');
  }
  return derive(jwt);
}

/** every key a stored value may have been encrypted with: the current one first, then the legacy JWT_SECRET one */
function readKeys(): Buffer[] {
  const keys: Buffer[] = [];
  if (process.env.APP_ENCRYPTION_KEY) keys.push(derive(process.env.APP_ENCRYPTION_KEY));
  if (process.env.JWT_SECRET) keys.push(derive(process.env.JWT_SECRET));
  return keys;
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
  const buf = Buffer.from(v.slice(PREFIX.length), 'base64');
  for (const k of readKeys()) {
    try {
      const d = createDecipheriv('aes-256-gcm', k, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
    } catch {
      /* not this key: try the next one */
    }
  }
  log.error('A stored secret could not be decrypted (APP_ENCRYPTION_KEY / JWT_SECRET changed?). It has to be entered again.');
  return '';
}
