"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Public = exports.IS_PUBLIC_KEY = void 0;
const common_1 = require("@nestjs/common");
/**
 * A route is protected unless it says `@Public()`.
 *
 * Marking the exception is visible in review; forgetting to add protection is
 * not. That inversion is the whole point of registering the guards globally.
 */
exports.IS_PUBLIC_KEY = 'isPublic';
const Public = () => (0, common_1.SetMetadata)(exports.IS_PUBLIC_KEY, true);
exports.Public = Public;
