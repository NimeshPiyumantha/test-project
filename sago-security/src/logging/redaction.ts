/**
 * ONE pino redaction path list, imported by every service.
 *
 * Seven services each maintaining their own list means the weakest one is the
 * one that leaks — and you find out from a log aggregator, not a test.
 */
export const REDACT_PATHS: readonly string[] = [
  '*.password',
  '*.token',
  '*.apiKey',
  '*.secret',
  '*.smtp.pass',
  'data.password',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
];

export const REDACT_CENSOR = '[REDACTED]';
