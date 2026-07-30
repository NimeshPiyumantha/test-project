import { sessionKey } from './edge';

describe('sessionKey', () => {
  it('returns null when there is no cookie header', () => {
    expect(sessionKey(undefined)).toBeNull();
    expect(sessionKey('')).toBeNull();
  });

  it('is stable for the same cookie and never returns the raw token', () => {
    const cookie = 'better-auth.session_token=SUPERSECRET; other=1';
    const a = sessionKey(cookie);
    const b = sessionKey(cookie);
    expect(a).toBe(b);
    expect(a).not.toContain('SUPERSECRET');
    expect(a).toHaveLength(20);
  });

  it('prefers the session/auth cookie so unrelated cookies do not change the key', () => {
    const withExtra = sessionKey(
      'better-auth.session_token=TOK; analytics=xyz',
    );
    const reordered = sessionKey(
      'analytics=DIFFERENT; better-auth.session_token=TOK',
    );
    expect(withExtra).toBe(reordered);
  });

  it('distinguishes different sessions', () => {
    expect(sessionKey('session=a')).not.toBe(sessionKey('session=b'));
  });
});
