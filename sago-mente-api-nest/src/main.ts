/**
 * sago-api bootstrap. The behaviour-preserving port of sago-mente-backend's
 * app.ts. Middleware ORDER is load-bearing (§1.1):
 *
 *   helmet → /api/me (getSession) → better-auth handler (RAW stream, before JSON)
 *          → express.json / urlencoded → Nest router (/api/v1, /health)
 *
 * better-auth's `toNodeHandler` reads the raw request stream to build a web
 * Request; a JSON body parser in front of it consumes that stream and breaks
 * sign-in/sign-up. So it is mounted BEFORE the parsers, exactly as the Express
 * app did. `bodyParser: false` stops Nest from installing its own parser first.
 */
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import helmet from 'helmet';
import express from 'express';
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node';
import type { Request, Response } from 'express';
import { AppModule } from './app.module';
import type { Env } from './config/env.schema';
import { AUTH_INSTANCE } from './common/auth/session.types';
import type { AuthInstance } from './auth/better-auth.factory';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false, // parsers mounted by hand below, after better-auth
  });
  app.useLogger(app.get(Logger));

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const auth = app.get<AuthInstance>(AUTH_INSTANCE);

  app.use(helmet());
  app.disable('x-powered-by');

  // ── Custom auth endpoint, BEFORE the better-auth catch-all (app.ts order) ──
  // GET /api/me → { user, session }, un-enveloped; anonymous → both null.
  app.use('/api/me', async (req: Request, res: Response) => {
    if (req.method !== 'GET') return res.status(404).end();
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    return res.json({
      user: session?.user ?? null,
      session: session?.session ?? null,
    });
  });

  // ── better-auth handler — RAW stream, before the JSON parser ──────────────
  // NOTE: the Express app wrapped this with a custom csrfProtection middleware.
  // That middleware is a follow-on port (tracked in the README); better-auth's
  // own trustedOrigins origin-check is active in the meantime.
  app.use('/api/auth', toNodeHandler(auth));

  // ── Body parsing — AFTER better-auth, matching app.ts:129-130 (100mb) ─────
  app.use(express.json({ limit: '100mb' }));
  app.use(express.urlencoded({ extended: true, limit: '100mb' }));

  // /health is excluded; everything else Nest-routed lives under /api/v1.
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });

  app.enableShutdownHooks();

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  app
    .get(Logger)
    .log(
      `sago-api listening on :${port} (${config.get('NODE_ENV', { infer: true })})`,
    );
}

void bootstrap();
