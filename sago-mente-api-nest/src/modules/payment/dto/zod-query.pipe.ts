import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, type ZodType } from 'zod';
import { ApiException } from '../../../common/errors/api.exception';

/**
 * Query counterpart of `ZodBodyPipe`, matching the backend `validate` middleware
 * for the query segment (module-local copy — same as invoice/custom-request/
 * proposal use).
 *
 * The backend parses `{ body, query, params }` against the schema but — because
 * Express 5 `req.query` is read-only — writes ONLY the transformed body back;
 * query keeps its raw string values and the service layer applies the `page`/
 * `limit` defaults itself. So validation still RUNS (bad query → the same
 * `Validation failed` error with field paths like `query.page`), but the values
 * the handler receives are the untouched strings.
 *
 * This pipe reproduces that: it validates by wrapping the incoming query as
 * `{ query: value }` (so a query error's path is `["query","page"]` → field
 * `"query.page"`, frozen), then returns the ORIGINAL `value` — NOT the coerced
 * parse output — so `pagination.page`/`limit` echo exactly what the client sent.
 */
@Injectable()
export class ZodQueryPipe implements PipeTransform {
  constructor(private readonly schema: ZodType) {}

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'query') return value;
    try {
      this.schema.parse({ query: value });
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
