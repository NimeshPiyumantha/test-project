/**
 * Module-local counterpart to the shared `ZodBodyPipe` (common/http). The
 * backend `validate()` middleware validates `req.query` against the
 * `z.object({ query })` schemas and coerces/rejects before the controller runs;
 * the incentive & redemption list routes rely on that (limit ≤ 100, `type` /
 * `status` enum membership). There is no shared query pipe in sago-api yet, so
 * this mirrors `ZodBodyPipe` exactly — wrapping the value as `{ query: value }`
 * and returning `parsed.query`, which preserves the frozen `"query.<field>"`
 * error paths. If a shared `ZodQueryPipe` is later added to common/http, replace
 * this import.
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
