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
export * from './errors/api.exception';
export * from './decorators/public.decorator';
export * from './decorators/current-user.decorator';
export * from './guards/service-token.guard';
export * from './guards/user-identity.guard';
export * from './pipes/zod-validation.pipe';
export * from './filters/http-exception.filter';
export * from './logging/redaction';
