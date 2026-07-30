"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ApiException = void 0;
const common_1 = require("@nestjs/common");
/**
 * An error that carries a machine-readable `code` and optional `details`
 * alongside the HTTP status, so a service's exception filter can render it into
 * whatever envelope that service's clients already expect.
 *
 * Subclassing HttpException means Nest's own machinery (guards, pipes,
 * interceptors) understands it.
 */
class ApiException extends common_1.HttpException {
    code;
    details;
    constructor(status, code, message, details) {
        super(message, status);
        this.code = code;
        this.details = details;
        this.name = 'ApiException';
    }
    static badRequest(message, details) {
        return new ApiException(common_1.HttpStatus.BAD_REQUEST, 'BAD_REQUEST', message, details);
    }
    static unauthorized(message = 'Unauthorized') {
        return new ApiException(common_1.HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', message);
    }
    static forbidden(message = 'Forbidden') {
        return new ApiException(common_1.HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
    }
    static notFound(message = 'Not found') {
        return new ApiException(common_1.HttpStatus.NOT_FOUND, 'NOT_FOUND', message);
    }
    static conflict(message) {
        return new ApiException(common_1.HttpStatus.CONFLICT, 'CONFLICT', message);
    }
    static tooManyRequests(message = 'Rate limit exceeded') {
        return new ApiException(common_1.HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', message);
    }
    static internal(message = 'Internal server error') {
        return new ApiException(common_1.HttpStatus.INTERNAL_SERVER_ERROR, 'INTERNAL', message);
    }
    /** Maps a bare HTTP status onto the codes the Express services used. */
    static codeForStatus(status) {
        switch (status) {
            case common_1.HttpStatus.BAD_REQUEST: return 'BAD_REQUEST';
            case common_1.HttpStatus.UNAUTHORIZED: return 'UNAUTHORIZED';
            case common_1.HttpStatus.FORBIDDEN: return 'FORBIDDEN';
            case common_1.HttpStatus.NOT_FOUND: return 'NOT_FOUND';
            case common_1.HttpStatus.CONFLICT: return 'CONFLICT';
            case common_1.HttpStatus.TOO_MANY_REQUESTS: return 'RATE_LIMITED';
            default: return status >= 500 ? 'INTERNAL' : 'ERROR';
        }
    }
}
exports.ApiException = ApiException;
