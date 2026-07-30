/**
 * The edge middleware chain, as plain Express handler factories.
 *
 * They are functions rather than NestMiddleware classes so main.ts can wire them
 * in one explicit, ordered `app.use(...)` chain — the order (helmet → CORS →
 * correlation-id → health → rate-limit → proxy) is load-bearing at an edge and
 * is clearer read top-to-bottom than inferred from Nest's middleware consumer.
 */
import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'nestjs-pino';
import { CORRELATION_ID_HEADER, REQUEST_ID_HEADER, resolveCorrelationId } from './correlation-id';
import type { RateLimiterService } from '../rate-limit/rate-limiter.service';

type Handler = (req: Request, res: Response, next: NextFunction) => void;

/** CORS allow-list. Never '*'. Unset ⇒ browsers get no cross-origin access. */
export function corsHandler(allowedOrigins: string[]): Handler {
  const allow = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allow.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] ??
          'Content-Type,Authorization,stripe-signature,x-correlation-id',
      );
    }
    if (req.method === 'OPTIONS' && origin) {
      res.status(204).end();
      return;
    }
    next();
  };
}

/** Mint/propagate the correlation id on the inbound headers + the response. */
export function correlationHandler(): Handler {
  return (req, res, next) => {
    const { id } = resolveCorrelationId(req.headers as Record<string, unknown>);
    req.headers[CORRELATION_ID_HEADER] = id;
    req.headers[REQUEST_ID_HEADER] = id;
    res.setHeader(CORRELATION_ID_HEADER, id);
    next();
  };
}

/**
 * Liveness/readiness for the gateway itself, on `/__gateway/*` so it never
 * collides with the proxied backend `/health`. Runs BEFORE rate limiting so a
 * load balancer's probes are never throttled.
 */
export function healthHandler(pingRedis: () => Promise<boolean>): Handler {
  return (req, res, next) => {
    if (req.path === '/__gateway/health') {
      res.json({ status: 'ok' });
      return;
    }
    if (req.path === '/__gateway/ready') {
      void pingRedis().then((ok) =>
        res
          .status(ok ? 200 : 503)
          .json({ status: ok ? 'ready' : 'degraded', redis: ok }),
      );
      return;
    }
    next();
  };
}

export interface RateLimitConfig {
  limiter: RateLimiterService;
  limit: number;
  windowMs: number;
  disabled: boolean;
  logger: Logger;
}

/**
 * Per-IP AND per-session edge rate limiting. Blocked if either bucket exceeds
 * its ceiling. FAILS OPEN on a limiter error — an edge that 500s every request
 * when Redis blips is a worse outage than a briefly-unenforced limit.
 */
export function rateLimitHandler(cfg: RateLimitConfig): Handler {
  return (req, res, next) => {
    if (cfg.disabled) return next();

    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const buckets = [`ip:${ip}`];
    const sid = sessionKey(req.headers.cookie);
    if (sid) buckets.push(`sid:${sid}`);

    void (async () => {
      try {
        let worst: Awaited<ReturnType<RateLimiterService['hit']>> | undefined;
        for (const bucket of buckets) {
          const d = await cfg.limiter.hit(bucket, cfg.limit, cfg.windowMs);
          if (!worst || d.remaining < worst.remaining) worst = d;
          if (!d.allowed) {
            res.setHeader('Retry-After', String(d.resetSeconds));
            setLimitHeaders(res, d.limit, 0, d.resetSeconds);
            res.status(429).json({
              success: false,
              message: 'Too many requests. Please retry later.',
            });
            return;
          }
        }
        if (worst) {
          setLimitHeaders(res, worst.limit, worst.remaining, worst.resetSeconds);
        }
        next();
      } catch (err) {
        cfg.logger.error(
          { err },
          'Rate limiter unavailable — allowing request (fail open)',
        );
        next();
      }
    })();
  };
}

function setLimitHeaders(
  res: Response,
  limit: number,
  remaining: number,
  resetSeconds: number,
): void {
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  res.setHeader('X-RateLimit-Reset', String(resetSeconds));
}

/**
 * A stable, non-reversible key for the caller's session cookie, if any. Hashing
 * means the gateway never stores or logs the raw session token.
 */
export function sessionKey(cookieHeader?: string): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(';')
    .map((c) => c.trim())
    .find((c) => /session|auth/i.test(c.split('=')[0] ?? ''));
  const token = match ?? cookieHeader;
  return createHash('sha256').update(token).digest('hex').slice(0, 20);
}
