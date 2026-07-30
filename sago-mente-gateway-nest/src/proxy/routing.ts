/**
 * The routing table, as a pure function — no Express, no I/O — so it is unit
 * testable and is the single place that decides which upstream a request goes to.
 *
 * Faithfulness rule: by default EVERYTHING goes to the Express domain backend
 * (sago-api), because it serves every route today. The gateway only diverts a
 * path when diverting it is a deliberate, listed decision:
 *
 *   · /webhooks/stripe        → sago-payment   (removes the backend double-proxy;
 *                                               architecture doc §3)
 *   · /api/notifications/*     → sago-notification, ONLY when the split flag is on
 *
 * Everything else — /api/v1/*, /api/auth/* (better-auth cookies), /api/me,
 * /api-docs, /health — is transparently forwarded to the backend, cookies and
 * all, so no current behaviour changes by introducing the gateway.
 */

export type UpstreamName = 'api' | 'payment' | 'notification';

export interface RoutingOptions {
  /** Divert client notification routes to sago-notification. Off by default. */
  routeNotificationToService: boolean;
}

/** Normalise so `/a`, `/a/`, `/a?x=1` and `/a/b` all compare cleanly. */
function pathOf(url: string): string {
  const q = url.indexOf('?');
  const path = q === -1 ? url : url.slice(0, q);
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/');
}

/**
 * Decide the upstream for a request URL (path + optional query string).
 * Never returns null — an unmatched path falls through to the backend, which
 * owns the 404, exactly as today.
 */
export function resolveUpstream(
  url: string,
  opts: RoutingOptions,
): UpstreamName {
  const path = pathOf(url);

  // Stripe webhook goes straight to the payment service, signature intact.
  if (isUnder(path, '/webhooks/stripe')) return 'payment';

  // Client notification/preference routes — only when explicitly split out.
  if (
    opts.routeNotificationToService &&
    (isUnder(path, '/api/notifications') ||
      isUnder(path, '/api/preferences') ||
      isUnder(path, '/api/devices'))
  ) {
    return 'notification';
  }

  // Everything else — domain routes, auth, docs, health — stays on the backend.
  return 'api';
}
