/**
 * Query-string sibling of `common/http/zod-validation.pipe.ts`. The backend
 * `validate()` middleware parsed `{ query }` and REPLACED `req.query` with the
 * coerced result (so `page`/`limit` become numbers with defaults). No shared
 * query pipe exists in sago-api yet, so this small mirror is kept module-local
 * (the same convention could be promoted to `common/http` when a second module
 * needs it). Error paths stay `"query.<field>"` because the value is re-wrapped
 * as `{ query: … }` before parsing — identical to the backend.
 */
import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { ApiException } from '../../../common/errors/api.exception';

@Injectable()
export class ZodQueryPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'query') return value;
    try {
      const parsed = this.schema.parse({ query: value }) as { query: unknown };
      return parsed.query;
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
