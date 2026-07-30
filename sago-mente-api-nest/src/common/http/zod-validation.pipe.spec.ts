import type { ArgumentMetadata } from '@nestjs/common';
import { z } from 'zod';
import { ZodBodyPipe } from './zod-validation.pipe';

const schema = z.object({
  body: z.object({
    name: z.string().min(1, 'Category name is required').trim(),
    parentID: z.string().nullable().optional(),
  }),
});

const BODY: ArgumentMetadata = { type: 'body', metatype: Object, data: '' };
const NON_BODY: ArgumentMetadata = { type: 'query', metatype: String, data: '' };

describe('ZodBodyPipe', () => {
  const pipe = new ZodBodyPipe(schema);

  it('returns the parsed (trimmed) body on success', () => {
    expect(pipe.transform({ name: '  Coaching  ' }, BODY)).toEqual({
      name: 'Coaching',
    });
  });

  it('passes non-body arguments through untouched', () => {
    expect(pipe.transform('raw', NON_BODY)).toBe('raw');
  });

  it('throws 400 "Validation failed" with the frozen "body.<field>" path', () => {
    try {
      pipe.transform({ name: '' }, BODY);
      throw new Error('should have thrown');
    } catch (err) {
      const e = err as {
        statusCode: number;
        message: string;
        errors: { field: string; message: string }[];
      };
      expect(e.statusCode).toBe(400);
      expect(e.message).toBe('Validation failed');
      expect(e.errors[0]).toEqual({
        field: 'body.name',
        message: 'Category name is required',
      });
    }
  });
});
