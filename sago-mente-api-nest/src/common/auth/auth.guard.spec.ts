import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AuthGuard } from './auth.guard';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type { SessionResolver, SessionResult } from './session.types';

const SESSION: SessionResult = {
  user: { id: 'u1', email: 'a@b.c', name: 'A', role: 'user', accountType: 'user' },
  session: { id: 's1', userId: 'u1', expiresAt: new Date() },
};

function ctxWith(): { ctx: ExecutionContext; req: Record<string, unknown> } {
  const req: Record<string, unknown> = { headers: {} };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

function reflectorFor(isPublic: boolean): Reflector {
  return {
    getAllAndOverride: (key: string) =>
      key === IS_PUBLIC_KEY ? isPublic : undefined,
  } as unknown as Reflector;
}

function resolver(
  impl: Partial<SessionResolver>,
): SessionResolver {
  return { getSession: jest.fn(), ...impl } as SessionResolver;
}

describe('AuthGuard', () => {
  it('protected + valid session → allows and attaches authUser/session', async () => {
    const { ctx, req } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(false),
      resolver({ getSession: jest.fn().mockResolvedValue(SESSION) }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.authUser).toBe(SESSION.user);
    expect(req.session).toBe(SESSION.session);
  });

  it('protected + no session → 401 "Not authenticated"', async () => {
    const { ctx } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(false),
      resolver({ getSession: jest.fn().mockResolvedValue(null) }),
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Not authenticated',
    });
  });

  it('protected + resolver throws → 401 "Invalid or expired session"', async () => {
    const { ctx } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(false),
      resolver({ getSession: jest.fn().mockRejectedValue(new Error('boom')) }),
    );
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid or expired session',
    });
  });

  it('public + no session → allowed anonymously (optionalAuth)', async () => {
    const { ctx, req } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(true),
      resolver({ getSession: jest.fn().mockResolvedValue(null) }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.authUser).toBeUndefined();
  });

  it('public + valid session → allowed AND attaches the user', async () => {
    const { ctx, req } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(true),
      resolver({ getSession: jest.fn().mockResolvedValue(SESSION) }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.authUser).toBe(SESSION.user);
  });

  it('public + resolver throws → still allowed, treated as anonymous', async () => {
    const { ctx, req } = ctxWith();
    const guard = new AuthGuard(
      reflectorFor(true),
      resolver({ getSession: jest.fn().mockRejectedValue(new Error('x')) }),
    );
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.authUser).toBeUndefined();
  });
});
