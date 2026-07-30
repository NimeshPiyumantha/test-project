"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CurrentUserId = void 0;
const common_1 = require("@nestjs/common");
const api_exception_1 = require("../errors/api.exception");
/**
 * Resolves the caller's user id, which the API gateway injects as `x-user-id`.
 * Pair it with a guard that rejects the request when the header is absent, so a
 * controller never has to check for null.
 */
exports.CurrentUserId = (0, common_1.createParamDecorator)((_data, ctx) => {
    const req = ctx.switchToHttp().getRequest();
    const userId = req.userId ?? req.header('x-user-id');
    if (!userId)
        throw api_exception_1.ApiException.unauthorized('No authenticated user');
    return userId;
});
