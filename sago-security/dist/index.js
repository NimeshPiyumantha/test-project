"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * @sago/security — the shared security layer.
 *
 * Ships CLASSES and FACTORIES, not Express middleware: each service registers
 * the same APP_GUARD / APP_PIPE / APP_FILTER, so a fix lands once and applies
 * everywhere.
 *
 * Where the two services' wire contracts genuinely differ — the service-token
 * transport, the error envelope, the validation-error body — the primitive is a
 * factory and the contract is supplied by the service. Imposing one shape would
 * break already-deployed callers, which is the opposite of what this package is
 * for.
 *
 * No domain logic. No state. Never imports from a service.
 */
__exportStar(require("./errors/api.exception"), exports);
__exportStar(require("./decorators/public.decorator"), exports);
__exportStar(require("./decorators/current-user.decorator"), exports);
__exportStar(require("./guards/service-token.guard"), exports);
__exportStar(require("./guards/user-identity.guard"), exports);
__exportStar(require("./pipes/zod-validation.pipe"), exports);
__exportStar(require("./filters/http-exception.filter"), exports);
__exportStar(require("./logging/redaction"), exports);
