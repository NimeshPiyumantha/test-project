/**
 * Ported verbatim from `sago-mente-backend/src/modules/service/service.model.ts`.
 * In the backend the enum lives on the service model; here it is currency-owned
 * reference data. When the `service` module is ported it will import this rather
 * than redeclare it — the enum has exactly one home.
 */
export enum Currency {
  LKR = 'LKR',
  MYR = 'MYR',
  USD = 'USD',
  EUR = 'EUR',
  GBP = 'GBP',
  SGD = 'SGD',
}
