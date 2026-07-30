/**
 * SEAM — `sago-mente-backend/src/lib/payment-gateway.ts` is NOT ported as a
 * module. The admin cascade-delete only needs ONE function from it,
 * `cancelStripeSubscription`, so it is reproduced here VERBATIM (same POST,
 * same `/api/v1/subscriptions/{id}/cancel` path, same bearer, same error text) —
 * identical to `internal/application/payment-gateway.seam.ts`. The
 * `BASE_URL`/`TOKEN` module constants become ConfigService reads
 * (PAYMENT_GATEWAY_URL / INTERNAL_SERVICE_TOKEN — the backend `appConfig.paymentGateway`).
 *
 * When the payment-gateway client is ported to its own shared module, delete
 * this and inject that instead.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema';

@Injectable()
export class PaymentGatewaySeamService {
  private readonly logger = new Logger(PaymentGatewaySeamService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  private async gatewayRequest<T>(path: string, body: unknown): Promise<T> {
    const baseUrl = this.config.get('PAYMENT_GATEWAY_URL', { infer: true });
    const token = this.config.get('INTERNAL_SERVICE_TOKEN', { infer: true });
    const url = `${baseUrl}${path}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ error: 'Unknown error' }));
      this.logger.error(
        { path, status: response.status, error },
        'Payment gateway request failed',
      );
      throw new Error(
        (error as any).error || `Gateway returned ${response.status}`,
      );
    }

    return response.json() as Promise<T>;
  }

  async cancelStripeSubscription(
    stripeSubId: string,
    body: { immediate?: boolean },
  ): Promise<any> {
    return this.gatewayRequest<any>(
      `/api/v1/subscriptions/${stripeSubId}/cancel`,
      body,
    );
  }
}
