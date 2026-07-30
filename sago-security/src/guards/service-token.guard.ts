import { CanActivate, ExecutionContext, Injectable, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ApiException } from '../errors/api.exception';

/**
 * Service-to-service authentication.
 *
 * The two existing services do NOT agree on the wire format, and that is not an
 * accident to be tidied away: each mirrors the Express service it replaced, and
 * its callers are already deployed.
 *
 *   notification  X-API-Key: <token>        401 "Missing X-API-Key header" / "Invalid API key"
 *   payment       Authorization: Bearer …   401 "Missing or invalid authorization header"
 *                                           403 "Invalid service token"
 *
 * So the guard is a factory: the mechanism is shared, the contract is supplied
 * by the service. Sharing a single hardcoded implementation would have silently
 * broken one of the two callers — which is exactly the kind of bug a shared
 * security package is supposed to prevent, not cause.
 *
 * The comparison is constant-time in both cases. A length-varying or
 * short-circuiting compare leaks the token one byte at a time.
 */
export interface ServiceTokenGuardOptions {
  /** Where the token is read from. */
  transport: 'x-api-key' | 'bearer';
  /** Config key holding the expected token. */
  configKey: string;
  /** Thrown when the header is absent or malformed. */
  missingError: () => ApiException;
  /** Thrown when the header is present but does not match. */
  invalidError: () => ApiException;
}

function readToken(req: Request, transport: ServiceTokenGuardOptions['transport']): string | undefined {
  if (transport === 'x-api-key') return req.header('x-api-key');

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length);
}

/** True only if both strings are the same length and the same bytes. */
export function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createServiceTokenGuard(
  options: ServiceTokenGuardOptions,
): Type<CanActivate> {
  @Injectable()
  class ServiceTokenGuard implements CanActivate {
    constructor(
      private readonly reflector: Reflector,
      private readonly config: ConfigService,
    ) {}

    canActivate(context: ExecutionContext): boolean {
      const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (isPublic) return true;

      const req = context.switchToHttp().getRequest<Request>();
      const provided = readToken(req, options.transport);
      if (!provided) throw options.missingError();

      // `get`, not `getOrThrow`: both services already guarantee the token is
      // present via their zod env schema, which fails the boot when it is not.
      // Reaching for it again here only adds a way to turn a wrong token into a
      // 500 instead of the 401/403 the callers expect. Absent config compares
      // against '' and fails closed.
      const expected = this.config.get<string>(options.configKey) ?? '';
      if (!constantTimeEquals(provided, expected)) throw options.invalidError();

      return true;
    }
  }

  return ServiceTokenGuard;
}
