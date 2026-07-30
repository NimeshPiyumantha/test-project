import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { ApiException } from '../errors/api.exception';

/**
 * Ported from `sago-mente-backend/src/middlewares/validate.middleware.ts` — the
 * plan (§4.4) says keep zod, do NOT rewrite the ~40 `*.validation.ts` files.
 *
 * The backend schemas are shaped `z.object({ body, query?, params? })` and are
 * parsed against `{ body, query, params }`, so a body error's path is
 * `["body", "name"]` → field `"body.name"`. That exact field string is part of
 * the frozen response, so this pipe reproduces it by wrapping the incoming body
 * as `{ body: value }` before parsing and returning `parsed.body`.
 *
 * Apply per route: `@Body(new ZodBodyPipe(createCategorySchema))`.
 */
@Injectable()
export class ZodBodyPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body') return value;
    try {
      const parsed = this.schema.parse({ body: value }) as { body: unknown };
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
}
