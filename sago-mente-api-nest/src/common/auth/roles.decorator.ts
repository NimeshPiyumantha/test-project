import { SetMetadata } from '@nestjs/common';

/**
 * `@Roles('admin', 'provider')` — ported from `require-role.middleware.ts`.
 *
 * The optional first argument is a custom denial message, mirroring
 * `requireRoleWithMessage`: some routes deliberately let a role do most of a job
 * but not finish it, and a bare "you do not have permission" names neither the
 * rule nor who can satisfy it. Default message is preserved verbatim.
 */
export const ROLES_KEY = 'roles';
export const ROLES_MESSAGE_KEY = 'rolesMessage';

export const DEFAULT_ROLE_DENIAL =
  'You do not have permission to access this resource';

export function Roles(...roles: string[]): MethodDecorator & ClassDecorator {
  return applyRoles(DEFAULT_ROLE_DENIAL, roles);
}

/** `@RolesWithMessage('Only an Admin can send', 'admin')`. */
export function RolesWithMessage(
  message: string,
  ...roles: string[]
): MethodDecorator & ClassDecorator {
  return applyRoles(message, roles);
}

function applyRoles(
  message: string,
  roles: string[],
): MethodDecorator & ClassDecorator {
  const setRoles = SetMetadata(ROLES_KEY, roles);
  const setMessage = SetMetadata(ROLES_MESSAGE_KEY, message);
  return (target: object, key?: string | symbol, descriptor?: unknown) => {
    setRoles(target, key as never, descriptor as never);
    setMessage(target, key as never, descriptor as never);
  };
}
