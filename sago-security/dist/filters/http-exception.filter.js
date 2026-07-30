"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.bareFormatter = exports.envelopedFormatter = void 0;
exports.createHttpExceptionFilter = createHttpExceptionFilter;
const common_1 = require("@nestjs/common");
const zod_1 = require("zod");
const api_exception_1 = require("../errors/api.exception");
const envelopedFormatter = (e) => ({
    success: false,
    error: {
        code: e.code,
        message: e.message,
        ...(e.details !== undefined ? { details: e.details } : {}),
    },
});
exports.envelopedFormatter = envelopedFormatter;
const bareFormatter = (e) => ({ error: e.message });
exports.bareFormatter = bareFormatter;
function normalise(exception, hideDetails, extra = []) {
    for (const normaliser of extra) {
        const result = normaliser(exception);
        if (result)
            return result;
    }
    if (exception instanceof zod_1.ZodError) {
        return {
            status: common_1.HttpStatus.BAD_REQUEST,
            code: 'VALIDATION_ERROR',
            message: 'Invalid request payload',
            details: exception.flatten().fieldErrors,
        };
    }
    // Mongoose duplicate key — surfaced as a conflict, never as a driver dump.
    if (exception?.code === 11000) {
        return {
            status: common_1.HttpStatus.CONFLICT,
            code: 'DUPLICATE_KEY',
            message: 'Duplicate key error',
        };
    }
    if (exception instanceof api_exception_1.ApiException) {
        return {
            status: exception.getStatus(),
            code: exception.code,
            message: exception.message,
            details: exception.details,
        };
    }
    if (exception instanceof common_1.HttpException) {
        const status = exception.getStatus();
        const payload = exception.getResponse();
        let message = exception.message;
        if (typeof payload === 'string') {
            message = payload;
        }
        else if (payload && typeof payload === 'object') {
            const record = payload;
            // A guard or controller may pin the exact wording via `{ error: "..." }`.
            if (typeof record.error === 'string')
                message = record.error;
            else if (typeof record.message === 'string')
                message = record.message;
            else if (Array.isArray(record.message))
                message = record.message.join(', ');
        }
        return { status, code: api_exception_1.ApiException.codeForStatus(status), message };
    }
    const err = exception;
    return {
        status: common_1.HttpStatus.INTERNAL_SERVER_ERROR,
        code: 'INTERNAL',
        message: hideDetails ? 'Internal server error' : (err?.message ?? 'Internal server error'),
    };
}
function createHttpExceptionFilter(options) {
    const hideInternalDetails = options.hideInternalDetails ?? (() => process.env.NODE_ENV === 'production');
    let HttpExceptionFilter = class HttpExceptionFilter {
        logger = new common_1.Logger('ExceptionFilter');
        catch(exception, host) {
            const ctx = host.switchToHttp();
            const res = ctx.getResponse();
            const req = ctx.getRequest();
            const normalised = normalise(exception, hideInternalDetails(), options.normalisers);
            if (normalised.status >= common_1.HttpStatus.INTERNAL_SERVER_ERROR) {
                this.logger.error({ method: req?.method, path: req?.originalUrl, err: exception }, 'Unhandled request error');
            }
            res.status(normalised.status).json(options.format(normalised));
        }
    };
    HttpExceptionFilter = __decorate([
        (0, common_1.Catch)()
    ], HttpExceptionFilter);
    return HttpExceptionFilter;
}
