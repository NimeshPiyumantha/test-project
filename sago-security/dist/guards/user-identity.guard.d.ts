import { CanActivate, ExecutionContext } from '@nestjs/common';
/**
 * Client-facing routes reach a service through the API gateway, which
 * authenticates the session and injects `x-user-id`. The service never sees a
 * session cookie, so this guard's only job is to insist the identity is present
 * before any controller code runs.
 *
 * Applied on the `@Public()` (gateway-facing) surface — those routes are exempt
 * from the service token, not from authentication.
 */
export declare class UserIdentityGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean;
}
