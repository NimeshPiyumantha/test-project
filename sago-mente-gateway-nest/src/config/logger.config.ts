/**
 * nestjs-pino wiring. The gateway sees every cookie and Authorization header of
 * every request, so the redaction list is the single most important config in
 * this service — a leak here logs a live session token.
 *
 * The correlation id is attached to every request log line via a custom prop, so
 * a single request is greppable end-to-end across the platform by one id.
 */
import { ConfigService } from '@nestjs/config';
import type { Params } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import type { Env } from './env.schema';

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
];

export function loggerFactory(config: ConfigService<Env, true>): Params {
  const isDevelopment =
    config.get('NODE_ENV', { infer: true }) === 'development';

  return {
    pinoHttp: {
      level: config.get('LOG_LEVEL', { infer: true }),
      base: { service: 'gateway' },
      customProps: (req: IncomingMessage) => ({
        correlationId: (req.headers['x-correlation-id'] as string) ?? undefined,
      }),
      transport: isDevelopment
        ? {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'HH:MM:ss.l',
              ignore: 'pid,hostname,service',
            },
          }
        : undefined,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      // Health probes fire every few seconds — logging them drowns real traffic.
      autoLogging: {
        ignore: (req) =>
          req.url === '/__gateway/health' || req.url === '/__gateway/ready',
      },
    },
  };
}
