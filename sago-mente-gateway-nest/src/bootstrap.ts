/**
 * The edge middleware chain, wired onto a Nest/Express app. Shared by main.ts
 * (production bootstrap) and the e2e test, so the test exercises the EXACT chain
 * that runs in production rather than a re-created approximation.
 *
 * Order is load-bearing:
 *   helmet → CORS allow-list → correlation-id → health → rate limit → proxy
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import type Redis from 'ioredis';
import type { Env } from './config/env.schema';
import { REDIS } from './redis/redis.module';
import { RateLimiterService } from './rate-limit/rate-limiter.service';
import {
  corsHandler,
  correlationHandler,
  healthHandler,
  rateLimitHandler,
} from './common/edge';
import { buildProxy } from './proxy/proxy.setup';

export function configureEdge(app: NestExpressApplication): void {
  const logger = app.get(Logger);
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const limiter = app.get(RateLimiterService);
  const redis = app.get<Redis>(REDIS);

  // Behind an ALB: trust the first proxy hop so req.ip is the real client.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );
  app.use(corsHandler(config.get('CORS_ORIGINS', { infer: true })));
  app.use(correlationHandler());
  app.use(
    healthHandler(async () => {
      try {
        return (await redis.ping()) === 'PONG';
      } catch {
        return false;
      }
    }),
  );
  app.use(
    rateLimitHandler({
      limiter,
      limit: config.get('RATE_LIMIT_MAX', { infer: true }),
      windowMs: config.get('RATE_LIMIT_WINDOW_MS', { infer: true }),
      disabled: config.get('RATE_LIMIT_DISABLED', { infer: true }),
      logger,
    }),
  );
  app.use(
    buildProxy({
      apiUrl: config.get('API_UPSTREAM_URL', { infer: true }),
      paymentUrl: config.get('PAYMENT_UPSTREAM_URL', { infer: true }),
      notificationUrl: config.get('NOTIFICATION_UPSTREAM_URL', { infer: true }),
      routeNotificationToService: config.get('ROUTE_NOTIFICATION_TO_SERVICE', {
        infer: true,
      }),
      proxyTimeoutMs: config.get('PROXY_TIMEOUT_MS', { infer: true }),
      logger,
    }),
  );
}
