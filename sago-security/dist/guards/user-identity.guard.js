"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UserIdentityGuard = void 0;
const common_1 = require("@nestjs/common");
const api_exception_1 = require("../errors/api.exception");
/**
 * Client-facing routes reach a service through the API gateway, which
 * authenticates the session and injects `x-user-id`. The service never sees a
 * session cookie, so this guard's only job is to insist the identity is present
 * before any controller code runs.
 *
 * Applied on the `@Public()` (gateway-facing) surface — those routes are exempt
 * from the service token, not from authentication.
 */
let UserIdentityGuard = class UserIdentityGuard {
    canActivate(context) {
        const req = context.switchToHttp().getRequest();
        const userId = req.userId ?? req.header('x-user-id');
        if (!userId)
            throw api_exception_1.ApiException.unauthorized('No authenticated user');
        req.userId = userId;
        return true;
    }
};
exports.UserIdentityGuard = UserIdentityGuard;
exports.UserIdentityGuard = UserIdentityGuard = __decorate([
    (0, common_1.Injectable)()
], UserIdentityGuard);
