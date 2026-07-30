import { HttpException } from '@nestjs/common';
/**
 * An error that carries a machine-readable `code` and optional `details`
 * alongside the HTTP status, so a service's exception filter can render it into
 * whatever envelope that service's clients already expect.
 *
 * Subclassing HttpException means Nest's own machinery (guards, pipes,
 * interceptors) understands it.
 */
export declare class ApiException extends HttpException {
    readonly code: string;
    readonly details?: unknown;
    constructor(status: number, code: string, message: string, details?: unknown);
    static badRequest(message: string, details?: unknown): ApiException;
    static unauthorized(message?: string): ApiException;
    static forbidden(message?: string): ApiException;
    static notFound(message?: string): ApiException;
    static conflict(message: string): ApiException;
    static tooManyRequests(message?: string): ApiException;
    static internal(message?: string): ApiException;
    /** Maps a bare HTTP status onto the codes the Express services used. */
    static codeForStatus(status: number): string;
}
