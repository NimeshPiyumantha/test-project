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
 * @sago/contracts — the ONLY cross-service coupling that is allowed to exist.
 *
 * Every payload that crosses a service boundary is a zod schema plus its
 * inferred type. The producer validates on publish, the consumer validates on
 * receive; that is what stops the two sides drifting.
 *
 * Rules:
 *   · No service imports another service's source. It imports this.
 *   · Never break a contract in place — publish `.v2` alongside `.v1` and retire
 *     `.v1` once every consumer has moved. With independently deployed services
 *     there is no moment when they all upgrade at once.
 *   · Queue names live here and never change during the migration.
 */
__exportStar(require("./events/notification.event"), exports);
__exportStar(require("./events/payment-notification.event"), exports);
__exportStar(require("./http/internal-callbacks"), exports);
