/**
 * The one place in sago-api that reads `process.env`. Validated at boot.
 *
 * This is intentionally a GROWING schema: it starts with the platform + first
 * ported module (currency) and gains a block per module as each is ported, so
 * "is this configured?" stays a boot-time question. Values and defaults mirror
 * `sago-mente-backend/src/config/app.config.ts` so behaviour does not change.
 */
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // ── Database ───────────────────────────────────────────────────────────
  MONGODB_URI: z
    .string()
    .min(1)
    .default('mongodb://localhost:27017/sago_mente'),
  /**
   * §2 P0. The backend defaulted dbName to `sago_mente`, but the target makes
   * the database explicit and mandatory so a missing value stops the boot rather
   * than silently writing to the wrong database.
   */
  MONGODB_DB_NAME: z
    .string()
    .min(1, 'MONGODB_DB_NAME must be set explicitly (architecture doc §2 P0)'),

  REDIS_URL: z.string().startsWith('redis').default('redis://localhost:6379'),

  // ── Notifications ──────────────────────────────────────────────────────
  // Fallback admin recipient when no user carries role:"admin" (mirrors
  // app.config.ts smtp.adminEmail). Empty = no fallback (publisher warns).
  ADMIN_EMAIL: z.string().optional().default(''),

  // ── Auth (better-auth) ─────────────────────────────────────────────────
  // Mirrors sago-mente-backend/src/config/app.config.ts `auth`. The secret is
  // the signing key for every session cookie — a weak value is a real weakness,
  // but the backend accepted a dev default, so parity keeps it non-fatal here
  // and it is enforced in production by the deploy config, not the schema.
  BETTER_AUTH_SECRET: z
    .string()
    .min(1)
    .default('dev-secret-change-me-in-production'),
  BETTER_AUTH_URL: z.string().url().default('http://localhost:4000'),
  // Comma-separated trusted frontend origins (better-auth trustedOrigins + CORS).
  CLIENT_URL: z
    .string()
    .default('http://localhost:3000')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  COOKIE_DOMAIN: z.string().optional(),
  USE_SECURE_COOKIES: z
    .enum(['auto', 'true', 'false'])
    .optional()
    .default('auto'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),

  // ── Field encryption (provider bank details — AES-256-GCM) ─────────────
  // Backend kept these optional (empty default) and enforced them in production
  // via validateRuntimeConfig; parity here. `common/crypto/encryption.ts` reads
  // them from process.env directly (it runs inside a Mongoose hook). ENCRYPTION_KEY
  // falls back to BETTER_AUTH_SECRET; ENCRYPTION_SALT is required at encrypt time.
  ENCRYPTION_KEY: z.string().optional().default(''),
  ENCRYPTION_SALT: z.string().optional().default(''),

  // ── S3 file storage ────────────────────────────────────────────────────
  // Mirrors app.config.ts `s3`: bucket private, read through the /files proxy.
  AWS_REGION: z.string().default('us-east-1'),
  AWS_S3_BUCKET: z.string().optional().default(''),
  // Object-key prefix, slashes trimmed/collapsed (e.g. prod/app → prod/app/<uuid>).
  AWS_S3_KEY_PREFIX: z
    .string()
    .optional()
    .default('uploads')
    .transform((v) => v.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/')),
  // Public base URL (CloudFront/custom domain), trailing slash stripped.
  AWS_S3_PUBLIC_URL: z
    .string()
    .optional()
    .default('')
    .transform((v) => v.replace(/\/+$/, '')),

  // ── Currency module (first ported) ─────────────────────────────────────
  CURRENCY_RATES_API_URL: z
    .string()
    .url()
    .default('https://latest.currency-api.pages.dev/v1/currencies/lkr.json'),
  CURRENCY_RATES_FALLBACK_URL: z
    .string()
    .url()
    .default(
      'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/lkr.json',
    ),
  // Seconds. Backend default: 30 minutes.
  CURRENCY_RATES_CACHE_TTL: z.coerce.number().int().positive().default(1800),
  CURRENCY_RATES_TIMEOUT_MS: z.coerce.number().int().positive().default(1200),

  // ── Internal service-to-service (sago-payment callbacks) ───────────────
  // Shared bearer token guarding /api/v1/internal/* (mirrors payment gateway's
  // INTERNAL_SERVICE_TOKEN) and the payment-gateway base URL for outbound calls.
  INTERNAL_SERVICE_TOKEN: z.string().optional().default(''),
  PAYMENT_GATEWAY_URL: z.string().url().default('http://localhost:4002'),

  // ── Inactive-account detection (admin) ─────────────────────────────────
  INACTIVITY_THRESHOLD_DAYS: z.coerce.number().int().positive().default(30),
  INACTIVITY_SCAN_CRON: z.string().default('0 8 * * *'),
  INACTIVITY_BATCH_SIZE: z.coerce.number().int().positive().default(500),

  // ── Test-upload (S3 smoke-test route; conditional) ─────────────────────
  // Mirrors app.config.ts testUpload: enabled in development, or when
  // ENABLE_TEST_UPLOAD=true + a secret header is supplied.
  ENABLE_TEST_UPLOAD: z.string().optional().default('false'),
  TEST_UPLOAD_SECRET: z.string().optional().default(''),

  // ── Booking (auto-deliver settlement hold) ─────────────────────────────
  PAYOUT_HOLD_DAYS: z.coerce.number().int().positive().default(7),

  // ── Payment economics (app.config defaults) ────────────────────────────
  PLATFORM_FEE_PERCENT: z.coerce.number().min(0).max(100).default(30),
  PAY_NOW_DISCOUNT_PERCENT: z.coerce.number().int().min(0).default(0),
  PAY_LATER_DUE_DAYS: z.coerce.number().int().min(0).default(7),

  // ── Provider onboarding ────────────────────────────────────────────────
  PROVIDER_REVIEW_TIMEFRAME: z.string().default('5 business days'),

  // ── Marketing (CRM + campaign + email delivery) ────────────────────────
  MARKETING_FROM_EMAIL: z.string().default(''),
  MARKETING_FROM_NAME: z.string().default('SAGO Mente'),
  MARKETING_REPLY_TO: z.string().default(''),
  MARKETING_SES_REGION: z.string().default('us-east-1'),
  MARKETING_SES_ENABLED: z.string().default('false'),
  MARKETING_SES_CONFIGURATION_SET: z.string().default(''),
  MARKETING_SMTP_HOST: z.string().default(''),
  MARKETING_SMTP_PORT: z.coerce.number().default(587),
  MARKETING_SMTP_SECURE: z.string().default('false'),
  MARKETING_SMTP_USER: z.string().default(''),
  MARKETING_SMTP_PASS: z.string().default(''),
  MARKETING_BATCH_SIZE: z.coerce.number().default(50),
  MARKETING_BATCH_DELAY_MS: z.coerce.number().default(1000),
  MARKETING_APPROVAL_THRESHOLD: z.coerce.number().default(500),
  MARKETING_PUBLIC_ASSET_URL: z.string().default(''),
  MARKETING_SNS_TOPIC_ARN: z.string().default(''),
  MARKETING_TOKEN_SECRET: z.string().optional(),
  MARKETING_VERIFY_EXPIRES: z.string().default('172800'),
  MARKETING_MAX_IMPORT_ROWS: z.coerce.number().default(5000),
});

export type Env = z.infer<typeof envSchema>;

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
