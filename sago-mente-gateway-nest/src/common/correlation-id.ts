/**
 * Correlation-id issuance (architecture doc §3, L1 — "request-id / correlation-id
 * issuance"). The gateway is the one place a request enters the platform, so it
 * is where a correlation id is minted if the caller did not supply one. Every
 * upstream and every log line downstream carries the same id, which is what
 * makes a request traceable across services.
 *
 * Kept as a pure function so it is testable without Express.
 */
import { ulid } from 'ulid';

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const REQUEST_ID_HEADER = 'x-request-id';

/** A correlation id is valid if it is a non-empty, bounded, safe token. */
export function isValidCorrelationId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    // header-injection / log-forging guard: no control chars, no CR/LF.
    /^[\w.:+/=-]+$/.test(value)
  );
}

/**
 * Resolve the correlation id for a request: honour a valid inbound header,
 * otherwise mint a fresh ULID. Returns the id and whether it was generated.
 */
export function resolveCorrelationId(inbound: {
  [CORRELATION_ID_HEADER]?: unknown;
  [REQUEST_ID_HEADER]?: unknown;
}): { id: string; generated: boolean } {
  const supplied =
    inbound[CORRELATION_ID_HEADER] ?? inbound[REQUEST_ID_HEADER];
  if (isValidCorrelationId(supplied)) {
    return { id: supplied, generated: false };
  }
  return { id: ulid(), generated: true };
}
