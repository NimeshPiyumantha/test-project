/**
 * Faithful reproduction of `sago-mente-backend/src/middlewares/validate.middleware.ts`
 * for the /admin/payout-requests routes, whose schemas validate SEVERAL segments
 * (params + body) in a SINGLE pass — something the per-segment `ZodBodyPipe` /
 * `ZodQueryPipe` / `ZodParamPipe` seams cannot express (each of those wraps only
 * its own slot and would spuriously report the OTHER required slot as missing).
 *
 * Like the backend middleware it parses `{ body, query, params }` against the
 * whole schema, writes the transformed body back onto the request (query/params
 * stay raw — the service layer applies its own defaults, exactly as in Express 5),
 * and maps a ZodError to the frozen `Validation failed` envelope with dotted field
 * paths (e.g. `body.rejectionReason`, `params.id`). Returns the transformed body.
 */
import { ZodError, type ZodType } from 'zod';
import type { Request } from 'express';
import { ApiException } from '../../../common/errors/api.exception';

export function validateRequest<T = unknown>(schema: ZodType, req: Request): T {
  try {
    const parsed = schema.parse({
      body: req.body,
      query: req.query,
      params: req.params,
    }) as { body: T };
    // Only body is writable — req.query and req.params are read-only in Express 5.
    req.body = parsed.body;
    return parsed.body;
  } catch (err) {
    if (err instanceof ZodError) {
      const errors = err.issues.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      throw ApiException.badRequest('Validation failed', errors);
    }
    throw err;
  }
}
