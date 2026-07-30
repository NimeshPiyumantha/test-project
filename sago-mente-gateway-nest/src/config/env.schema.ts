/**
 * The ONLY place in this service that reads `process.env`.
 * Everything else injects `ConfigService`. Validated at boot; a missing or
 * malformed value fails the process immediately rather than surfacing as a
 * routing 502 hours later.
 *
 * The gateway holds NO secrets of its own (no DB, no Stripe key, no auth
 * secret) — it terminates edge concerns and forwards. Its config is upstream
 * URLs and edge policy only.
 */
import { z } from 'zod';

const httpUrl = z
  .string()
  .url()
  .refine((v) => v.startsWith('http://') || v.startsWith('https://'), {
    message: 'must be an http(s) URL',
  });

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // ── Upstreams the gateway routes to ────────────────────────────────────
  // The Express domain backend (sago-api) receives everything by default.
  API_UPSTREAM_URL: httpUrl.default('http://localhost:4000'),
  // sago-payment receives the Stripe webhook DIRECTLY — this removes the
  // backend→gateway double-proxy hop the architecture doc §3 calls out.
  PAYMENT_UPSTREAM_URL: httpUrl.default('http://localhost:4002'),
  // sago-notification. Not routed by default (the backend still serves client
  // notification routes today); wired via ROUTE_NOTIFICATION_TO_SERVICE so the
  // split is an explicit, reversible flag, not a silent behaviour change.
  NOTIFICATION_UPSTREAM_URL: httpUrl.default('http://localhost:4001'),
  ROUTE_NOTIFICATION_TO_SERVICE: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),

  // ── Edge policy ────────────────────────────────────────────────────────
  // Comma-separated CORS allow-list. Never '*'. Unset ⇒ no cross-origin
  // browser access (server-to-server callers send no Origin and are unaffected).
  CORS_ORIGINS: csv,
  // Max proxied body size. The Express backend accepted 100mb (file uploads),
  // so the default matches it — shrinking it here would silently break uploads.
  BODY_LIMIT: z.string().default('100mb'),

  // ── Rate limiting (Redis-backed, per-IP + per-principal) ───────────────
  REDIS_URL: z.string().startsWith('redis').default('redis://localhost:6379'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // Generous ceiling — this is a DoS backstop at the edge, not abuse shaping.
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(600),
  // Set to disable the limiter entirely (e.g. when an upstream WAF owns it).
  RATE_LIMIT_DISABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),

  // Upstream request timeout before the gateway returns 504.
  PROXY_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
});

export type Env = z.infer<typeof envSchema>;

/** Passed to `ConfigModule.forRoot({ validate })` — throws, so the boot fails. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}
