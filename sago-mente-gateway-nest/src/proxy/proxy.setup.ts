/**
 * Reverse-proxy wiring. One `http-proxy-middleware` instance selects its upstream
 * per request via the pure `resolveUpstream` table (proxy/routing.ts), so the
 * routing decision stays testable and this file stays glue.
 *
 * The body is streamed untouched — no body parser runs before the proxy — which
 * is what lets the Stripe raw body and better-auth's cookie/stream handling pass
 * through the gateway unchanged. The correlation id set on req.headers upstream
 * of this handler is forwarded automatically.
 */
import { createProxyMiddleware } from 'http-proxy-middleware';
import type { RequestHandler } from 'express';
import type { Logger } from 'nestjs-pino';
import { resolveUpstream, type UpstreamName } from './routing';

export interface ProxyConfig {
  apiUrl: string;
  paymentUrl: string;
  notificationUrl: string;
  routeNotificationToService: boolean;
  proxyTimeoutMs: number;
  logger: Logger;
}

export function buildProxy(cfg: ProxyConfig): RequestHandler {
  const targets: Record<UpstreamName, string> = {
    api: cfg.apiUrl,
    payment: cfg.paymentUrl,
    notification: cfg.notificationUrl,
  };

  return createProxyMiddleware({
    target: cfg.apiUrl, // default; `router` overrides per request
    changeOrigin: true,
    xfwd: true, // append X-Forwarded-* so upstreams see the real client
    proxyTimeout: cfg.proxyTimeoutMs,
    timeout: cfg.proxyTimeoutMs,
    router: (req) =>
      targets[
        resolveUpstream(req.url ?? '/', {
          routeNotificationToService: cfg.routeNotificationToService,
        })
      ],
    on: {
      error: (err: NodeJS.ErrnoException, req, res) => {
        const timedOut = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
        cfg.logger.error(
          { err: err.message, code: err.code, url: (req as { url?: string }).url },
          'Gateway upstream error',
        );
        // `res` is a raw ServerResponse here, not an Express Response.
        const response = res as import('http').ServerResponse;
        if (response.headersSent || response.writableEnded) return;
        response.statusCode = timedOut ? 504 : 502;
        response.setHeader('content-type', 'application/json');
        response.end(
          JSON.stringify({
            success: false,
            message: timedOut
              ? 'Upstream service timed out.'
              : 'Upstream service is unavailable.',
          }),
        );
      },
    },
  });
}
