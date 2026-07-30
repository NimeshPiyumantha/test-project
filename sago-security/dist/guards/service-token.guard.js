"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.constantTimeEquals = constantTimeEquals;
exports.createServiceTokenGuard = createServiceTokenGuard;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const core_1 = require("@nestjs/core");
const node_crypto_1 = require("node:crypto");
const public_decorator_1 = require("../decorators/public.decorator");
function readToken(req, transport) {
    if (transport === 'x-api-key')
        return req.header('x-api-key');
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer '))
        return undefined;
    return header.slice('Bearer '.length);
}
/** True only if both strings are the same length and the same bytes. */
function constantTimeEquals(a, b) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && (0, node_crypto_1.timingSafeEqual)(left, right);
}
function createServiceTokenGuard(options) {
    let ServiceTokenGuard = class ServiceTokenGuard {
        reflector;
        config;
        constructor(reflector, config) {
            this.reflector = reflector;
            this.config = config;
        }
        canActivate(context) {
            const isPublic = this.reflector.getAllAndOverride(public_decorator_1.IS_PUBLIC_KEY, [
                context.getHandler(),
                context.getClass(),
            ]);
            if (isPublic)
                return true;
            const req = context.switchToHttp().getRequest();
            const provided = readToken(req, options.transport);
            if (!provided)
                throw options.missingError();
            // `get`, not `getOrThrow`: both services already guarantee the token is
            // present via their zod env schema, which fails the boot when it is not.
            // Reaching for it again here only adds a way to turn a wrong token into a
            // 500 instead of the 401/403 the callers expect. Absent config compares
            // against '' and fails closed.
            const expected = this.config.get(options.configKey) ?? '';
            if (!constantTimeEquals(provided, expected))
                throw options.invalidError();
            return true;
        }
    };
    ServiceTokenGuard = __decorate([
        (0, common_1.Injectable)(),
        __metadata("design:paramtypes", [core_1.Reflector,
            config_1.ConfigService])
    ], ServiceTokenGuard);
    return ServiceTokenGuard;
}
