import { ExceptionFilter, Type } from '@nestjs/common';
/**
 * One error filter, two envelopes — because the two services' clients already
 * expect different shapes and neither may change:
 *
 *   enveloped (notification)  { success: false, error: { code, message, details? } }
 *   bare      (payment)       { error: "<message>" }
 *
 * A shared filter that imposed one shape would break the other service's
 * clients. The *behaviour* is shared: same status mapping, same "never leak a
 * stack trace or a Mongo error in production" rule, same logging threshold.
 * Only the final serialisation differs.
 */
export interface NormalisedError {
    status: number;
    code: string;
    message: string;
    details?: unknown;
}
export type ErrorEnvelopeFormatter = (error: NormalisedError) => unknown;
export declare const envelopedFormatter: ErrorEnvelopeFormatter;
export declare const bareFormatter: ErrorEnvelopeFormatter;
/**
 * Recognises an error this package cannot know about — a Mongoose
 * ValidationError, a Stripe error — and normalises it. Returning `undefined`
 * passes the error to the next normaliser. This is how a service adds its own
 * error types without the shared package taking a dependency on their libraries.
 */
export type ErrorNormaliser = (exception: unknown) => NormalisedError | undefined;
export interface ExceptionFilterOptions {
    format: ErrorEnvelopeFormatter;
    /** Consulted in order, before the built-in rules. */
    normalisers?: readonly ErrorNormaliser[];
    /** Hide the message and stack of unhandled 5xx errors. Default: NODE_ENV === 'production'. */
    hideInternalDetails?: () => boolean;
}
export declare function createHttpExceptionFilter(options: ExceptionFilterOptions): Type<ExceptionFilter>;
