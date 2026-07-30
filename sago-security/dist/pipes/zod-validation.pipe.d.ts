import { PipeTransform } from '@nestjs/common';
import { ZodError } from 'zod';
import type { ZodSchema } from 'zod';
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
export declare class ZodValidationPipe<T = unknown> implements PipeTransform<unknown, T> {
    private readonly schema;
    private readonly onError;
    constructor(schema: ZodSchema<T>, onError?: ZodErrorFactory);
    transform(value: unknown): T;
}
