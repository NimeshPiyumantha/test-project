// Key material must be present before the module derives (and caches) the key.
process.env.ENCRYPTION_SALT = 'test-salt';
process.env.ENCRYPTION_KEY = 'test-encryption-key-at-least-32-bytes-long';

import { encrypt, decrypt, maskString } from './encryption';

describe('encryption', () => {
  it('round-trips a value through encrypt → decrypt', () => {
    const secret = 'MY-BANK-ACCT-000123456789';
    const ciphertext = encrypt(secret);
    expect(ciphertext).not.toBe(secret);
    expect(ciphertext.length).toBeGreaterThan(44); // IV+tag+data, base64
    expect(decrypt(ciphertext)).toBe(secret);
  });

  it('produces a different ciphertext each time (random IV)', () => {
    expect(encrypt('same')).not.toBe(encrypt('same'));
  });

  it('passes empty/falsy values through untouched', () => {
    expect(encrypt('')).toBe('');
    expect(decrypt('')).toBe('');
  });
});

describe('maskString', () => {
  it('shows only the last N characters', () => {
    expect(maskString('1234567890', 4)).toBe('******7890');
    expect(maskString('SWIFT123', 3)).toBe('*****123');
  });

  it('returns short and null values unchanged', () => {
    expect(maskString('12', 4)).toBe('12');
    expect(maskString(null)).toBeNull();
  });
});
