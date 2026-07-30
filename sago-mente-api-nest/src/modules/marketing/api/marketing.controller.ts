/**
 * Ported from `sago-mente-backend/src/modules/marketing/marketing.controller.ts`
 * + `marketing.routes.ts`. Base path (frozen): /api/v1/marketing.
 *
 * PARTIAL PORT — this controller implements the CRM **contacts** and
 * **suppression-list** slices only (the self-contained core services ported in
 * this pass). Route paths, HTTP methods, role guards, response messages and the
 * static-before-`:id` declaration order are all copied verbatim from the Express
 * routes file. The remaining route groups (public subscribe/verify/unsubscribe,
 * webhook, dashboard, settings, template-images, sender-identities, subscribers,
 * imports, templates, segments, campaigns, mailcraft, users) are NOT yet
 * implemented — see the module blockers list.
 *
 * Guards: authenticated by the global AuthGuard; role gates use `@Roles(...)`
 * with the same MARKETING_* role sets the Express `requireRole(...)` used.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../../common/decorators/public.decorator';
import { Roles } from '../../../common/auth/roles.decorator';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import type { AuthUser } from '../../../common/auth/session.types';
import { ApiResponse } from '../../../common/http/api-response';
import { ApiException } from '../../../common/errors/api.exception';
import {
  MARKETING_ACCESS_ROLES,
  MARKETING_EDIT_ROLES,
  MARKETING_SEND_ROLES,
} from '../domain/marketing.constants';
import { SuppressionService } from '../application/suppression.service';
import {
  MarketingContactService,
  type ContactSegment,
} from '../application/marketing-contact.service';
import { MarketingSegmentService } from '../application/marketing-segment.service';
import { MarketingWebhookService } from '../application/marketing-webhook.service';
import { AdminAuditSeamService } from '../application/admin-audit.seam';
import { MarketingSubscriberService } from '../application/marketing-subscriber.service';
import {
  SubscriberSource,
  SubscriberStatus,
} from '../domain/marketing-subscriber.schema';
import { MarketingSettingsService } from '../application/marketing-settings.service';
import type { MarketingTransportSetting } from '../domain/marketing-settings.schema';
import { SenderIdentityService } from '../application/sender-identity.service';

/** `req.query.x` → `String(x)` or undefined, matching the backend `str()` helper. */
function str(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

@Controller('marketing')
export class MarketingController {
  constructor(
    private readonly contacts: MarketingContactService,
    private readonly segments: MarketingSegmentService,
    private readonly webhook: MarketingWebhookService,
    private readonly subscribers: MarketingSubscriberService,
    private readonly settings: MarketingSettingsService,
    private readonly senders: SenderIdentityService,
    private readonly suppression: SuppressionService,
    private readonly audit: AdminAuditSeamService,
  ) {}

  private adminContext(req: Request, user: AuthUser) {
    return { adminId: user.id, adminEmail: user.email, ipAddress: req.ip };
  }

  private pageParams(query: Record<string, unknown>) {
    return {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 20,
    };
  }

  /* ── Public subscriber lifecycle — mounted first ─────────── */

  @Public()
  @Post('subscribe')
  async publicSubscribe(
    @Req() req: Request,
    @Body() body: Record<string, unknown>,
  ) {
    const outcome = await this.subscribers.subscribe({
      email: String(body.email ?? ''),
      name: body.name ? String(body.name) : null,
      source: body.source as SubscriberSource | undefined,
      interests: Array.isArray(body.interests)
        ? body.interests.map(String)
        : [],
      country: body.country ? String(body.country) : null,
      ip: req.ip ?? null,
      userAgent: req.get('user-agent') ?? null,
    });
    const messages = {
      created: 'Thanks! Please check your inbox to confirm your subscription.',
      resent:
        "You're almost there — your subscription is still pending. We've re-sent the confirmation link to your inbox.",
      resubscribed:
        "Welcome back! Please check your inbox to confirm you'd like to receive our newsletter again.",
      already_verified:
        'This email address is already subscribed to our newsletter.',
      suppressed:
        "This email address can't be subscribed right now. If you believe this is a mistake, please contact support.",
    };
    return ApiResponse.success(
      {
        submitted: true,
        outcome,
        alreadySubscribed: outcome === 'already_verified',
      },
      messages[outcome],
    );
  }

  @Public()
  @Post('verify')
  async publicVerify(
    @Query('token') queryToken: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    const subscriber = await this.subscribers.verifySubscriber(
      String(queryToken ?? body.token ?? ''),
    );
    return ApiResponse.success(
      { email: subscriber.email, status: subscriber.status },
      'Your subscription is confirmed.',
    );
  }

  @Public()
  @Get('unsubscribe')
  async publicUnsubscribeContext(
    @Query('email') email: string | undefined,
    @Query('token') token: string | undefined,
  ) {
    const context = await this.subscribers.unsubscribeContext(
      String(email ?? ''),
      String(token ?? ''),
    );
    return ApiResponse.success(context, 'Unsubscribe confirmation');
  }

  @Public()
  @Post('unsubscribe')
  async publicUnsubscribe(@Body() body: Record<string, unknown>) {
    await this.subscribers.unsubscribe(
      String(body.email ?? ''),
      String(body.token ?? ''),
      'unsubscribe-link',
      body.campaignId ? String(body.campaignId) : null,
    );
    return ApiResponse.success(
      { unsubscribed: true },
      'You have been unsubscribed.',
    );
  }

  /* ── Public: SES → SNS provider webhook ──────────────────────
   * No session (AWS has no cookies); authenticated by the SNS message signature
   * (see SnsSignatureService). Declared FIRST, like the Express public block.
   *
   * BODY-PARSER SEAM: SNS posts `Content-Type: text/plain`, which the global
   * `express.json()` (main.ts) does not parse — so `body` arrives empty and the
   * handler answers `rejected: "not an SNS message"`. Restoring the frozen
   * behaviour requires a route-scoped parser
   * (`express.json({ type: ["application/json","text/plain"], limit: "1mb" })`)
   * mounted for POST /api/v1/marketing/webhooks/email-provider in main.ts — a
   * bootstrap-owned change, listed in the port blockers.
   */
  @Public()
  @Post('webhooks/email-provider')
  @HttpCode(200)
  async providerWebhook(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.webhook.handleProviderWebhook(body);

    if (result.rejected) {
      // 403, not 200. A rejected message did not come from our topic, so there is
      // no SNS retry to suppress — and answering 200 to a forgery would tell an
      // attacker their payload was accepted. The reason is deliberately NOT echoed
      // back: it would turn this endpoint into an oracle for tuning a forgery.
      res.status(403);
      return { success: false, message: 'Rejected' };
    }

    // 200 for everything verified, including events we ignore. A non-2xx makes SNS
    // retry, and retrying an event we simply don't care about would have it hammer
    // us until the topic's retry policy gives up.
    return ApiResponse.success(result, 'Event received');
  }

  /* ── Mail server settings (admin only) ───────────────────── */

  @Roles('admin')
  @Get('settings')
  async getSettings() {
    return ApiResponse.success(
      await this.settings.getSettingsForAdmin(),
      'Mail settings',
    );
  }

  @Roles('admin')
  @Put('settings')
  async updateSettings(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const saved = await this.settings.saveSettings({
      transport: body.transport as MarketingTransportSetting,
      fromEmail: String(body.fromEmail ?? ''),
      fromName: body.fromName as string | undefined,
      replyTo: (body.replyTo as string | null | undefined) ?? null,
      smtpHost: body.smtpHost as string | undefined,
      smtpPort: Number(body.smtpPort) || 587,
      smtpSecure: Boolean(body.smtpSecure),
      smtpUser: body.smtpUser as string | undefined,
      smtpPass: body.smtpPass as string | undefined,
      sesRegion: body.sesRegion as string | undefined,
      sesConfigurationSet: body.sesConfigurationSet as string | undefined,
      updatedBy: ctx.adminId,
    });

    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.settings.update',
      module: 'marketing',
      targetId: 'default',
      details: {
        transport: saved.transport,
        fromEmail: saved.fromEmail,
        smtpHost: saved.smtpHost,
        smtpUser: saved.smtpUser,
      },
    });
    return ApiResponse.success(saved, 'Mail settings saved');
  }

  @Roles('admin')
  @Post('settings/test')
  async testSettings() {
    const result = await this.settings.testConnection();
    return ApiResponse.success(
      result,
      result.ok ? 'Connection successful' : 'Connection failed',
    );
  }

  /* ── Sender identities ───────────────────────────────────── */

  @Roles(...MARKETING_EDIT_ROLES)
  @Get('sender-identities/sendable')
  async listSendableSenders(@CurrentUser() user: AuthUser) {
    return ApiResponse.success(
      await this.senders.listSendable(user.role),
      'Sender identities',
    );
  }

  @Roles('admin')
  @Get('sender-identities')
  async listSenderIdentities() {
    return ApiResponse.success(await this.senders.list(), 'Sender identities');
  }

  @Roles('admin')
  @Post('sender-identities')
  async createSenderIdentity(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const identity = await this.senders.create({
      email: String(body.email ?? ''),
      displayName: String(body.displayName ?? ''),
      replyTo: (body.replyTo as string | null | undefined) ?? null,
      isDefault: Boolean(body.isDefault),
      allowedRoles: Array.isArray(body.allowedRoles)
        ? body.allowedRoles.map(String)
        : [],
      createdBy: ctx.adminId,
    });
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.sender.create',
      module: 'marketing',
      targetId: String(identity._id),
      details: { email: identity.email, isDefault: identity.isDefault },
    });
    return ApiResponse.created(identity, 'Sender identity added');
  }

  @Roles('admin')
  @Patch('sender-identities/:id')
  async updateSenderIdentity(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const identity = await this.senders.update(String(id), body);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.sender.update',
      module: 'marketing',
      targetId: String(identity._id),
      details: {
        email: identity.email,
        isDefault: identity.isDefault,
        active: identity.active,
      },
    });
    return ApiResponse.success(identity, 'Sender identity updated');
  }

  @Roles('admin')
  @Delete('sender-identities/:id')
  async deactivateSenderIdentity(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const ctx = this.adminContext(req, user);
    const identity = await this.senders.deactivate(String(id));
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.sender.deactivate',
      module: 'marketing',
      targetId: String(identity._id),
      details: { email: identity.email },
    });
    return ApiResponse.success(identity, 'Sender identity deactivated');
  }

  @Roles('admin')
  @Post('sender-identities/:id/check')
  async refreshSenderVerification(@Param('id') id: string) {
    const identity = await this.senders.refreshVerification(String(id));
    return ApiResponse.success(
      identity,
      `Status: ${identity.verificationStatus}`,
    );
  }

  @Roles('admin')
  @Post('sender-identities/:id/verify')
  async requestSenderVerification(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const ctx = this.adminContext(req, user);
    const result = await this.senders.requestSesVerification(String(id));
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.sender.request_verification',
      module: 'marketing',
      targetId: String(id),
      details: { status: result.status },
    });
    return ApiResponse.success(result, result.message);
  }

  /* ── Subscribers ─────────────────────────────────────────── */

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('subscribers')
  async listSubscribers(@Query() query: Record<string, unknown>) {
    const result = await this.subscribers.listSubscribers({
      status: str(query.status),
      source: str(query.source),
      search: str(query.search),
      ...this.pageParams(query),
    });
    return ApiResponse.paginated(result);
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Patch('subscribers/:id')
  async updateSubscriber(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const updated = await this.subscribers.updateSubscriberStatus(
      String(id),
      body.status as SubscriberStatus,
      ctx.adminId,
    );
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.subscriber.status',
      module: 'marketing',
      targetId: String(id),
      details: { status: body.status, email: updated.email },
    });
    return ApiResponse.success(updated, 'Subscriber updated');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Post('subscribers/:id/resend-verification')
  async resendSubscriberVerification(@Param('id') id: string) {
    await this.subscribers.resendVerification(String(id));
    return ApiResponse.success({ sent: true }, 'Verification email sent');
  }

  /* ── Suppression list ────────────────────────────────────── */

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('suppressions')
  async listSuppressions(@Query() query: Record<string, unknown>) {
    const result = await this.suppression.listSuppressions({
      reason: str(query.reason),
      search: str(query.search),
      ...this.pageParams(query),
    });
    return ApiResponse.paginated(result);
  }

  @Roles(...MARKETING_SEND_ROLES)
  @Delete('suppressions/:email')
  async removeSuppression(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('email') emailParam: string,
  ) {
    const ctx = this.adminContext(req, user);
    const email = String(emailParam ?? '');
    const removed = await this.suppression.unsuppressEmail(email);
    if (!removed) {
      throw ApiException.notFound(
        'That address is not on the suppression list',
      );
    }

    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.suppression.remove',
      module: 'marketing',
      targetId: email,
      details: { email },
    });
    return ApiResponse.success(
      { email, removed: true },
      'Removed from the suppression list',
    );
  }

  /* ── CRM contacts ────────────────────────────────────────── */

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('contacts')
  async listContacts(@Query() query: Record<string, unknown>) {
    const result = await this.contacts.listContacts({
      segment: str(query.segment) as ContactSegment | undefined,
      status: str(query.status),
      sector: str(query.sector),
      industryId: str(query.industryId),
      region: str(query.region),
      ownerId: str(query.ownerId),
      location: str(query.location),
      designation: str(query.designation),
      source: str(query.source),
      interest: str(query.interest),
      addedFrom: str(query.addedFrom),
      addedTo: str(query.addedTo),
      search: str(query.search),
      ...this.pageParams(query),
    });
    return ApiResponse.paginated(result);
  }

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('contacts/filters')
  async getContactFilters() {
    const options = await this.contacts.getContactFilterOptions();
    return ApiResponse.success(options, 'Contact filter options');
  }

  /** Counts for the CRM's sidebar + summary cards (docx §3.1). Static → before :id. */
  @Roles(...MARKETING_ACCESS_ROLES)
  @Header('Cache-Control', 'no-store')
  @Get('contacts/segments')
  async getContactSegments() {
    const counts = await this.contacts.getSegmentCounts();
    return ApiResponse.success(counts, 'Contact segments');
  }

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('contacts/:id')
  async getContact(@Param('id') id: string) {
    const history = await this.contacts.getContactHistory(String(id));
    return ApiResponse.success(history, 'Contact');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Post('contacts')
  async createContact(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const contact = await this.contacts.createContact(body as never);
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.contact.create',
      module: 'marketing',
      targetId: String(contact._id),
      details: { email: contact.email },
    });
    return ApiResponse.created(contact, 'Contact created');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Patch('contacts/:id')
  async updateContact(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const ctx = this.adminContext(req, user);
    const contact = await this.contacts.updateContact(
      String(id),
      body,
      ctx.adminId,
    );
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.contact.update',
      module: 'marketing',
      targetId: String(id),
      details: { email: contact.email },
    });
    return ApiResponse.success(contact, 'Contact updated');
  }

  @Roles(...MARKETING_SEND_ROLES)
  @Delete('contacts/:id')
  async deleteContact(
    @Req() req: Request,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    const ctx = this.adminContext(req, user);
    await this.contacts.deleteContact(String(id));
    await this.audit.logAdminAction({
      ...ctx,
      action: 'marketing.contact.delete',
      module: 'marketing',
      targetId: String(id),
      details: {},
    });
    return ApiResponse.success({ deleted: true }, 'Contact deleted');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Post('contacts/:id/notes')
  async addContactNote(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const note = await this.contacts.addNote({
      contactId: String(id),
      note: String(body.note ?? ''),
      createdBy: user.id,
      createdByName: (user as { name?: string }).name ?? null,
    });
    return ApiResponse.created(note, 'Note added');
  }

  /* ── Segments ────────────────────────────────────────────── */

  @Roles(...MARKETING_ACCESS_ROLES)
  @Get('segments')
  async listSegments(@Query() query: Record<string, unknown>) {
    const result = await this.segments.listSegments(this.pageParams(query));
    return ApiResponse.paginated(result);
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Post('segments')
  async createSegment(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    const segment = await this.segments.createSegment({
      ...(body as object),
      createdBy: user.id,
    } as never);
    return ApiResponse.created(segment, 'Segment created');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Patch('segments/:id')
  async updateSegment(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const segment = await this.segments.updateSegment(String(id), body);
    return ApiResponse.success(segment, 'Segment updated');
  }

  @Roles(...MARKETING_EDIT_ROLES)
  @Delete('segments/:id')
  async deleteSegment(@Param('id') id: string) {
    await this.segments.deleteSegment(String(id));
    return ApiResponse.success({ deleted: true }, 'Segment deleted');
  }

  /** The pre-send audience summary: selected, excluded, and final count. */
  @Roles(...MARKETING_ACCESS_ROLES)
  @Post('segments/preview')
  async previewSegment(@Body() body: Record<string, unknown>) {
    const preview = await this.segments.previewAudience({
      segmentId: body.segmentId ? String(body.segmentId) : undefined,
      rules: body.rules as never,
    });
    return ApiResponse.success(preview, 'Audience preview');
  }
}
