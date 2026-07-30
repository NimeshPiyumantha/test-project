import { Injectable, PipeTransform } from '@nestjs/common';
import { ZodError } from 'zod';
import type { ZodSchema } from 'zod';
import { ApiException } from '../errors/api.exception';

/**
 * Keeps zod as the validation library — the existing `*.validation.ts` schemas
 * are reused as-is rather than rewritten into class-validator. A DTO is a zod
 * schema plus its inferred type; the pipe parses and narrows before a service
 * ever sees the value.
 *
 * `onError` is injectable because the two services report validation failures
 * differently (one returns a field list, one returns a fixed message string),
 * and both shapes are already in production.
 */
export type ZodErrorFactory = (error: ZodError) => Error;

const defaultOnError: ZodErrorFactory = (error) =>
  new ApiException(400, 'VALIDATION_ERROR', 'Invalid request payload', error.flatten().fieldErrors);

@Injectable()
export class ZodValidationPipe<T = unknown> implements PipeTransform<unknown, T> {
  constructor(
    private readonly schema: ZodSchema<T>,
    private readonly onError: ZodErrorFactory = defaultOnError,
  ) {}

  transform(value: unknown): T {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) throw this.onError(err);
      throw err;
    }
  }
}
