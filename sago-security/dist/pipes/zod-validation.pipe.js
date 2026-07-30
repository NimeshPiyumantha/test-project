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
exports.ZodValidationPipe = void 0;
const common_1 = require("@nestjs/common");
const zod_1 = require("zod");
const api_exception_1 = require("../errors/api.exception");
const defaultOnError = (error) => new api_exception_1.ApiException(400, 'VALIDATION_ERROR', 'Invalid request payload', error.flatten().fieldErrors);
let ZodValidationPipe = class ZodValidationPipe {
    schema;
    onError;
    constructor(schema, onError = defaultOnError) {
        this.schema = schema;
        this.onError = onError;
    }
    transform(value) {
        try {
            return this.schema.parse(value);
        }
        catch (err) {
            if (err instanceof zod_1.ZodError)
                throw this.onError(err);
            throw err;
        }
    }
};
exports.ZodValidationPipe = ZodValidationPipe;
exports.ZodValidationPipe = ZodValidationPipe = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [Function, Function])
], ZodValidationPipe);
