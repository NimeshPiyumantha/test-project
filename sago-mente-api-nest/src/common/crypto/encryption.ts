/**
 * Ported verbatim from `sago-mente-backend/src/lib/encryption.ts`.
 * AES-256-GCM for sensitive fields (provider bank details). The plan (§2.3, L5)
 * moves this to `@sago/security/crypto` eventually; kept local for now.
 *
 * This is the ONE place outside `config/` that reads `process.env` directly, and
 * deliberately so: it runs inside a Mongoose pre-save hook and instance methods,
 * where NestJS DI (ConfigService) is not reachable. Semantics match the backend
 * exactly — key = ENCRYPTION_KEY || BETTER_AUTH_SECRET, salt = ENCRYPTION_SALT
 * (required at encrypt/decrypt time), derived once via scryptSync and cached.
 */
import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const TAG_LENGTH = 16;

let cachedKey: Buffer | null = null;

function getKey(): Buffer {
  if (!cachedKey) {
    const encryptionSalt = process.env.ENCRYPTION_SALT ?? '';
    const keyMaterial =
      process.env.ENCRYPTION_KEY ||
      process.env.BETTER_AUTH_SECRET ||
      'dev-secret-change-me-in-production';

    if (!encryptionSalt) {
      throw new Error('ENCRYPTION_SALT is missing');
    }
    cachedKey = crypto.scryptSync(keyMaterial, encryptionSalt, 32);
  }
  return cachedKey;
}

/** Encrypt → base64(IV + auth tag + ciphertext). */
export const encrypt = (plainText: string): string => {
  if (!plainText) return plainText;
  const key = getKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag();
  const packed = Buffer.concat([iv, tag, Buffer.from(encrypted, 'hex')]);
  return packed.toString('base64');
};

/** Decrypt a base64 payload produced by encrypt(). */
export const decrypt = (encryptedBase64: string): string => {
  if (!encryptedBase64) return encryptedBase64;
  const key = getKey();
  const packed = Buffer.from(encryptedBase64, 'base64');
  const iv = packed.subarray(0, IV_LENGTH);
  const tag = packed.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = packed.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  let decrypted = decipher.update(ciphertext.toString('hex'), 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
};

/** Mask a string, showing only the last N characters. */
export const maskString = (
  value: string | null,
  showLast = 4,
): string | null => {
  if (!value) return value;
  if (value.length <= showLast) return value;
  return '*'.repeat(value.length - showLast) + value.slice(-showLast);
};
