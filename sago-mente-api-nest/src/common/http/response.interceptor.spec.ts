import { lastValueFrom, of } from 'rxjs';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { ResponseInterceptor } from './response.interceptor';
import { ApiResponse } from './api-response';

function contextReturning() {
  const res = { status: jest.fn().mockReturnThis() };
  const ctx = {
    switchToHttp: () => ({ getResponse: () => res }),
  } as unknown as ExecutionContext;
  return { ctx, res };
}

function handlerOf(value: unknown): CallHandler {
  return { handle: () => of(value) };
}

describe('ResponseInterceptor', () => {
  const interceptor = new ResponseInterceptor();

  it('wraps ApiSuccess as { success, message, data }', async () => {
    const { ctx, res } = contextReturning();
    const out = await lastValueFrom(
      interceptor.intercept(ctx, handlerOf(ApiResponse.success({ a: 1 }))),
    );
    expect(out).toEqual({ success: true, message: 'Success', data: { a: 1 } });
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('honours a created (201) status', async () => {
    const { ctx, res } = contextReturning();
    await lastValueFrom(
      interceptor.intercept(ctx, handlerOf(ApiResponse.created({ id: 'x' }))),
    );
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('renders paginated WITHOUT a message key, with pagination math', async () => {
    const { ctx } = contextReturning();
    const out = (await lastValueFrom(
      interceptor.intercept(
        ctx,
        handlerOf(
          ApiResponse.paginated({ docs: [1, 2], total: 5, page: 1, limit: 2 }),
        ),
      ),
    )) as Record<string, unknown>;
    expect(out).toEqual({
      success: true,
      data: [1, 2],
      pagination: { total: 5, page: 1, limit: 2, totalPages: 3 },
    });
    expect('message' in out).toBe(false);
  });

  it('includes summary only when present', async () => {
    const { ctx } = contextReturning();
    const out = (await lastValueFrom(
      interceptor.intercept(
        ctx,
        handlerOf(
          ApiResponse.paginated({
            docs: [],
            total: 0,
            page: 1,
            limit: 10,
            summary: { count: 0 },
          }),
        ),
      ),
    )) as Record<string, unknown>;
    expect(out.summary).toEqual({ count: 0 });
  });

  it('sets 204 and empty body for noContent', async () => {
    const { ctx, res } = contextReturning();
    const out = await lastValueFrom(
      interceptor.intercept(ctx, handlerOf(ApiResponse.noContent())),
    );
    expect(res.status).toHaveBeenCalledWith(204);
    expect(out).toBeUndefined();
  });

  it('passes a plain value through un-enveloped (raw routes)', async () => {
    const { ctx } = contextReturning();
    const raw = { status: 'ok', timestamp: 't' };
    const out = await lastValueFrom(interceptor.intercept(ctx, handlerOf(raw)));
    expect(out).toBe(raw);
  });
});
