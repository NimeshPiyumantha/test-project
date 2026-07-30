"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REDACT_CENSOR = exports.REDACT_PATHS = void 0;
/**
 * ONE pino redaction path list, imported by every service.
 *
 * Seven services each maintaining their own list means the weakest one is the
 * one that leaks — and you find out from a log aggregator, not a test.
 */
exports.REDACT_PATHS = [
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
exports.REDACT_CENSOR = '[REDACTED]';
