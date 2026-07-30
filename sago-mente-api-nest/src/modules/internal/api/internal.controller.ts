/**
 * Ported from internal.controller.ts + internal.routes.ts.
 * Base path (frozen): /api/v1/internal — sago-payment → sago-api callbacks.
 * Every route is guarded by the shared service token (ServiceTokenGuard, applied
 * at the controller level, mirroring `router.use(requireServiceToken)`), and is
 * @Public() so the global session AuthGuard does not also demand a user session
 * (these are machine-to-machine calls carrying a Bearer service token, not a
 * user cookie). Response messages are copied verbatim.
 */
import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Public } from '../../../common/decorators/public.decorator';
import { ApiResponse } from '../../../common/http/api-response';
import { ServiceTokenGuard } from './service-token.guard';
import {
  InternalService,
  type ChargeDisputeData,
  type CustomerUpdateData,
  type InvoiceNotifyData,
  type PaymentConfirmData,
  type PaymentFailedData,
  type PaymentMethodUpdateData,
  type RefundCompleteData,
  type SetupIntentData,
  type SubscriptionUpdateData,
} from '../application/internal.service';

@Public()
@UseGuards(ServiceTokenGuard)
@Controller('internal')
export class InternalController {
  constructor(private readonly service: InternalService) {}

  @Post('payment/confirm')
  async paymentConfirm(@Body() data: PaymentConfirmData) {
    const result = await this.service.confirmPaymentFromGateway(data);
    return ApiResponse.success(
      { paymentRef: result.paymentRef },
      'Payment confirmed',
    );
  }

  @Post('payment/failed')
  async paymentFailed(@Body() data: PaymentFailedData) {
    const result = await this.service.markPaymentFailed(data);
    return ApiResponse.success(
      result ? { paymentRef: result.paymentRef } : null,
      'Payment failure recorded',
    );
  }

  @Post('subscription/update')
  async subscriptionUpdate(@Body() data: SubscriptionUpdateData) {
    const result = await this.service.handleSubscriptionUpdate(data);
    return ApiResponse.success(result, 'Subscription updated');
  }

  @Post('refund/complete')
  async refundComplete(@Body() data: RefundCompleteData) {
    const result = await this.service.handleRefundComplete(data);
    return ApiResponse.success(
      result ? { paymentRef: result.paymentRef } : null,
      'Refund processed',
    );
  }

  @Post('payment-method/update')
  async paymentMethodUpdate(@Body() data: PaymentMethodUpdateData) {
    await this.service.handlePaymentMethodUpdate(data);
    return ApiResponse.success(null, 'Payment method event processed');
  }

  @Post('invoice/notify')
  async invoiceNotify(@Body() data: InvoiceNotifyData) {
    await this.service.handleInvoiceNotify(data);
    return ApiResponse.success(null, 'Invoice notification processed');
  }

  @Post('setup-intent/update')
  async setupIntentUpdate(@Body() data: SetupIntentData) {
    await this.service.handleSetupIntentUpdate(data);
    return ApiResponse.success(null, 'Setup intent event processed');
  }

  @Post('customer/update')
  async customerUpdate(@Body() data: CustomerUpdateData) {
    await this.service.handleCustomerUpdate(data);
    return ApiResponse.success(null, 'Customer event processed');
  }

  @Post('charge/dispute')
  async chargeDispute(@Body() data: ChargeDisputeData) {
    await this.service.handleChargeDispute(data);
    return ApiResponse.success(null, 'Charge dispute processed');
  }
}
