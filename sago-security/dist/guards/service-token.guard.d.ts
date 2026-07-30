import { CanActivate, Type } from '@nestjs/common';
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
/** True only if both strings are the same length and the same bytes. */
export declare function constantTimeEquals(a: string, b: string): boolean;
export declare function createServiceTokenGuard(options: ServiceTokenGuardOptions): Type<CanActivate>;
