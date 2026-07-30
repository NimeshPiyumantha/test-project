/**
 * A route is protected unless it says `@Public()`.
 *
 * Marking the exception is visible in review; forgetting to add protection is
 * not. That inversion is the whole point of registering the guards globally.
 */
export declare const IS_PUBLIC_KEY = "isPublic";
export declare const Public: () => import("@nestjs/common").CustomDecorator<string>;
