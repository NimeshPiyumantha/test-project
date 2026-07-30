import { SetMetadata } from '@nestjs/common';

/**
 * A route is protected unless it says `@Public()`.
 *
 * Marking the exception is visible in review; forgetting to add protection is
 * not. That inversion is the whole point of registering the guards globally.
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
