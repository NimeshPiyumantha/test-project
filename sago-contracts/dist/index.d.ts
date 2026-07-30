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
export * from './events/notification.event';
export * from './events/payment-notification.event';
export * from './http/internal-callbacks';
