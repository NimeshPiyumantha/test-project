import {
  CORRELATION_ID_HEADER,
  REQUEST_ID_HEADER,
  isValidCorrelationId,
  resolveCorrelationId,
} from './correlation-id';

describe('isValidCorrelationId', () => {
  it('accepts a bounded, safe token', () => {
    expect(isValidCorrelationId('01J8Z3K9ABCDEF')).toBe(true);
    expect(isValidCorrelationId('req-123.4:5/6=7')).toBe(true);
  });

  it('rejects empty, oversized, or control-char values (log-forging guard)', () => {
    expect(isValidCorrelationId('')).toBe(false);
    expect(isValidCorrelationId('x'.repeat(201))).toBe(false);
    expect(isValidCorrelationId('bad\r\ninjected')).toBe(false);
    expect(isValidCorrelationId('has space')).toBe(false);
    expect(isValidCorrelationId(undefined)).toBe(false);
    expect(isValidCorrelationId(42)).toBe(false);
  });
});

describe('resolveCorrelationId', () => {
  it('honours a valid inbound x-correlation-id', () => {
    const r = resolveCorrelationId({ [CORRELATION_ID_HEADER]: 'abc123' });
    expect(r).toEqual({ id: 'abc123', generated: false });
  });

  it('falls back to x-request-id when correlation id is absent', () => {
    const r = resolveCorrelationId({ [REQUEST_ID_HEADER]: 'rid-9' });
    expect(r).toEqual({ id: 'rid-9', generated: false });
  });

  it('mints a fresh ULID when nothing valid is supplied', () => {
    const r = resolveCorrelationId({ [CORRELATION_ID_HEADER]: 'has space' });
    expect(r.generated).toBe(true);
    expect(r.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/); // Crockford base32 ULID
  });

  it('mints a fresh id for a totally empty header bag', () => {
    const r = resolveCorrelationId({});
    expect(r.generated).toBe(true);
    expect(r.id.length).toBe(26);
  });
});
