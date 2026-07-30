import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY, ROLES_MESSAGE_KEY } from './roles.decorator';
import type { AuthUser } from './session.types';

function ctxWith(authUser?: Partial<AuthUser>): ExecutionContext {
  const req = { authUser };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

function reflectorFor(roles?: string[], message?: string): Reflector {
  return {
    getAllAndOverride: (key: string) =>
      key === ROLES_KEY ? roles : key === ROLES_MESSAGE_KEY ? message : undefined,
  } as unknown as Reflector;
}

describe('RolesGuard', () => {
  it('allows a route with no @Roles', () => {
    const guard = new RolesGuard(reflectorFor(undefined));
    expect(guard.canActivate(ctxWith({ role: 'user' }))).toBe(true);
  });

  it('allows when the user ROLE matches', () => {
    const guard = new RolesGuard(reflectorFor(['admin']));
    expect(guard.canActivate(ctxWith({ role: 'admin', accountType: 'user' }))).toBe(
      true,
    );
  });

  it('allows when the ACCOUNT TYPE matches even though the role does not (the critical rule)', () => {
    const guard = new RolesGuard(reflectorFor(['provider']));
    expect(
      guard.canActivate(ctxWith({ role: 'user', accountType: 'provider' })),
    ).toBe(true);
  });

  it('defaults both role and accountType to "user"', () => {
    const guard = new RolesGuard(reflectorFor(['user']));
    expect(guard.canActivate(ctxWith({}))).toBe(true);
  });

  it('forbids with the default message when neither matches', () => {
    const guard = new RolesGuard(reflectorFor(['admin']));
    expect(() => guard.canActivate(ctxWith({ role: 'user', accountType: 'user' }))).toThrow(
      'You do not have permission to access this resource',
    );
  });

  it('uses a custom denial message when provided', () => {
    const guard = new RolesGuard(reflectorFor(['admin'], 'Only an Admin can send'));
    expect(() =>
      guard.canActivate(ctxWith({ role: 'user', accountType: 'user' })),
    ).toThrow('Only an Admin can send');
  });

  it('401s when there is no authenticated user at all', () => {
    const guard = new RolesGuard(reflectorFor(['admin']));
    expect(() => guard.canActivate(ctxWith(undefined))).toThrow('Not authenticated');
  });
});
