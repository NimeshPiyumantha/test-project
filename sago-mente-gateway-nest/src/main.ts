/**
 * sago-gateway — the platform edge (architecture doc §3, L1).
 *
 * The request path is ONE explicit Express middleware chain, in a load-bearing
 * order, defined in bootstrap.ts (shared with the e2e test):
 *
 *   helmet → CORS allow-list → correlation-id → health → rate limit → proxy
 *
 * No body parser runs before the proxy, so the Stripe raw body and better-auth's
 * cookie/stream handling pass through untouched. The gateway holds no database
 * and no secret of its own — it terminates edge concerns and forwards.
 */
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import type { Env } from './config/env.schema';
import { configureEdge } from './bootstrap';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // The proxy streams raw bytes; Nest must not install a body parser.
    bodyParser: false,
  });

  const logger = app.get(Logger);
  app.useLogger(logger);
  app.enableShutdownHooks();

  configureEdge(app);

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  logger.log(
    `sago-gateway listening on :${port} (${config.get('NODE_ENV', { infer: true })}) → ` +
      `api=${config.get('API_UPSTREAM_URL', { infer: true })} ` +
      `payment=${config.get('PAYMENT_UPSTREAM_URL', { infer: true })}`,
  );
}

void bootstrap();
