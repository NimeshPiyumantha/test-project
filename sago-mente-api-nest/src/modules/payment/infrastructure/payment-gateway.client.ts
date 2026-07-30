/**
 * Ported from `sago-mente-backend/src/lib/payment-gateway.ts` — ONLY the four
 * functions the payment service actually calls (`createBookingCheckout`,
 * `createBookingCheckoutWithSavedCard`, `requestRefund`, `verifyCheckoutSession`)
 * plus the `gatewayRequest`/`gatewayGet` transport helpers and the request/
 * response types they use. Fetch semantics, paths, bearer auth and error text
 * are copied VERBATIM.
 *
 * The backend `appConfig.paymentGateway.{url,serviceToken}` module constants
 * become ConfigService reads (PAYMENT_GATEWAY_URL / INTERNAL_SERVICE_TOKEN —
 * both already in env.schema). `logger` → Nest `Logger`.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema';

// ─── Types ─────────────────────────────────────────────────

export interface BookingCheckoutRequest {
  userId: string;
  email: string;
  name: string;
  bookingId: string;
  bookingRef: string;
  amount: number; // In minor unit (e.g. cents)
  currency: string; // ISO 4217 lowercase, e.g. myr, lkr, usd
  description: string;
  successUrl: string;
  cancelUrl: string;
}

export interface RefundRequest {
  transactionId: string;
  amount?: number;
  reason: string;
}

export interface CheckoutResponse {
  transactionId: string;
  checkoutUrl: string;
  sessionId: string;
}

export interface RefundResponse {
  refundId: string;
  status: 'pending' | 'succeeded';
}

// Verify checkout session directly with Stripe (bypasses webhook chain)
export interface VerifySessionResult {
  status: string;
  transactionRef?: string;
  type?: string;
  stripeSubscriptionId?: string;
  callbackSent?: boolean;
  alreadyProcessed?: boolean;
  message?: string;
}

// ─── Saved-Card Booking Types ───────────────────────────

export interface SavedCardBookingCheckoutRequest {
  userId: string;
  email: string;
  name: string;
  bookingId: string;
  bookingRef: string;
  amount: number;
  currency: string;
  description: string;
  paymentMethodId: string;
}

export interface SavedCardPaymentResponse {
  transactionId: string;
  status: 'succeeded' | 'requires_action' | 'failed';
  clientSecret?: string;
  paymentIntentId?: string;
}

@Injectable()
export class PaymentGatewayClient {
  private readonly logger = new Logger(PaymentGatewayClient.name);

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

  private async gatewayGet<T>(path: string): Promise<T> {
    const baseUrl = this.config.get('PAYMENT_GATEWAY_URL', { infer: true });
    const token = this.config.get('INTERNAL_SERVICE_TOKEN', { infer: true });
    const url = `${baseUrl}${path}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ error: 'Unknown error' }));
      throw new Error(
        (error as any).error || `Gateway returned ${response.status}`,
      );
    }

    return response.json() as Promise<T>;
  }

  // Checkout
  async createBookingCheckout(
    body: BookingCheckoutRequest,
  ): Promise<CheckoutResponse> {
    return this.gatewayRequest<CheckoutResponse>(
      '/api/v1/checkout/booking',
      body,
    );
  }

  async createBookingCheckoutWithSavedCard(
    body: SavedCardBookingCheckoutRequest,
  ): Promise<SavedCardPaymentResponse> {
    return this.gatewayRequest<SavedCardPaymentResponse>(
      '/api/v1/checkout/booking/saved-card',
      body,
    );
  }

  // Refund
  async requestRefund(body: RefundRequest): Promise<RefundResponse> {
    return this.gatewayRequest<RefundResponse>('/api/v1/refund', body);
  }

  async verifyCheckoutSession(sessionId: string): Promise<VerifySessionResult> {
    return this.gatewayGet<VerifySessionResult>(
      `/api/v1/checkout/verify/${sessionId}`,
    );
  }
}
