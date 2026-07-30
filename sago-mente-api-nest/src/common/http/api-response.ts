/**
 * The response envelope, ported byte-for-byte from
 * `sago-mente-backend/src/utils/api-response.ts`. The migration plan (§1.1)
 * freezes THREE distinct shapes — a client may be matching them exactly:
 *
 *   success()   → { success: true, message, data }
 *   paginated() → { success: true, summary?, data: [], pagination: {...} }   (NO message key)
 *   noContent() → 204, empty body
 *
 * Controllers return one of these marker objects; ResponseInterceptor renders it.
 * A controller that returns a plain value (e.g. /health, /api/me) is passed
 * through UNwrapped — those routes are deliberately un-enveloped (§1.1).
 */

export class ApiSuccess<T = unknown> {
  constructor(
    public readonly data: T = null as T,
    public readonly message = 'Success',
    public readonly statusCode = 200,
  ) {}
}

export interface PaginatedInput {
  docs: unknown[];
  total: number;
  page: number;
  limit: number;
  summary?: unknown;
}

export class ApiPaginated {
  constructor(public readonly input: PaginatedInput) {}
}

export class ApiNoContent {}

/** Ergonomic constructors so controllers read like the Express originals. */
export const ApiResponse = {
  success<T>(data: T = null as T, message = 'Success', statusCode = 200) {
    return new ApiSuccess(data, message, statusCode);
  },
  created<T>(data: T = null as T, message = 'Created') {
    return new ApiSuccess(data, message, 201);
  },
  noContent() {
    return new ApiNoContent();
  },
  paginated(input: PaginatedInput) {
    return new ApiPaginated(input);
  },
};
