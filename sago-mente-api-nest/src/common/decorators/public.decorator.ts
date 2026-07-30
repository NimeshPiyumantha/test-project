import { SetMetadata } from '@nestjs/common';

/**
 * Marks a route as exempt from the global AuthGuard. The guard is not wired yet
 * (it arrives with the first authenticated module, alongside the better-auth
 * port), but the decorator is introduced now so ported public routes declare
 * their intent from the start — the target posture is default-deny, `@Public()`
 * to opt out (architecture doc §4.3 L3).
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
