import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { ApiException } from '../../../common/errors/api.exception';

/**
 * Param counterpart of `ZodQueryPipe`, matching the backend `validate` middleware
 * for the `params` segment.
 *
 * The backend parses `{ body, query, params }` against the schema but writes back
 * ONLY the transformed body (Express `req.params` is read-only) — so params
 * validation still RUNS (bad param → the same `Validation failed` error with a
 * field path like `params.id`), while the handler receives the untouched raw
 * value. This pipe reproduces that: it wraps the incoming value as
 * `{ params: { <name>: value } }` (so the error path is `["params","id"]` →
 * field `"params.id"`, frozen), then returns the ORIGINAL value.
 */
@Injectable()
export class ZodParamPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'param') return value;
    const name = metadata.data ?? 'id';
    try {
      this.schema.parse({ params: { [name]: value } });
      return value;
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
