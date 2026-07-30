/**
 * Resolves the caller's user id, which the API gateway injects as `x-user-id`.
 * Pair it with a guard that rejects the request when the header is absent, so a
 * controller never has to check for null.
 */
export declare const CurrentUserId: (...dataOrPipes: unknown[]) => ParameterDecorator;
