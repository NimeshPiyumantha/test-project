/**
 * ONE pino redaction path list, imported by every service.
 *
 * Seven services each maintaining their own list means the weakest one is the
 * one that leaks — and you find out from a log aggregator, not a test.
 */
export declare const REDACT_PATHS: readonly string[];
export declare const REDACT_CENSOR = "[REDACTED]";
