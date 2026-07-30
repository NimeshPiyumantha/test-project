# sago-api (NestJS) — the domain backend port

The behaviour-preserving NestJS port of `sago-mente-backend` (26 modules, 266
files, ~73.5k lines, 420 routes). Repo 5 of the SAGO Mente target architecture.

Follows `../../docs/SAGO-NestJS-Migration-Plan.md` (the contract) and
`../../docs/SAGO-NestJS-Route-Inventory.md` (the per-route checklist). **This is
an in-progress, incremental port**: the platform layer + one reference module are
built; the remaining 25 modules are ported one at a time, each behaviour-frozen
and tested, and appended to `app.module.ts` + `config/env.schema.ts` as they land.

## The rule that governs every commit here

**Behaviour is frozen** (plan §1.1). Same route paths, methods, status codes,
response bytes, error messages (including the British-spelled `"Unauthorised"`),
middleware order, collection names and queue names. The Next.js and Flutter
clients must not be able to tell the framework changed. The only things allowed
to change are the mechanics of how the framework calls the code (plan §1.2).

The three frozen envelope shapes and the error shape are implemented once, in
`src/common/http/` and `src/common/errors/`, and covered by tests.

## What is built (the platform + module 1)

```
src/
  main.ts                         helmet · global prefix /api/v1 (health excluded)
  app.module.ts                   ConfigModule (zod, fail-fast) · Mongoose (dbName explicit, P0)
                                  · pino · Redis · ResponseInterceptor · HttpExceptionFilter (global)
  config/
    env.schema.ts                 GROWS one block per ported module
    database.config.ts            dbName ALWAYS explicit
    logger.config.ts · redis.module.ts
  common/
    http/api-response.ts          ApiSuccess · ApiPaginated · ApiNoContent  (the 3 frozen shapes)
    http/response.interceptor.ts  renders them; raw passthrough for un-enveloped routes
    errors/api.exception.ts       ported ApiError verbatim (messages frozen)
    errors/exception.filter.ts    ApiException · Multer {code} · Nest 404 → "Route not found" · 500
    decorators/public.decorator.ts  @Public() — for the global AuthGuard (arrives with better-auth)
  modules/
    health/                       GET /health → { status, timestamp }  (un-enveloped)
    currency/                     GET /api/v1/currency/rates            (module 1, ported)
      api/ · application/ · domain/
```

Verified: **typecheck ✅ · 100 tests ✅ · build ✅** — currency rate logic, the three
envelope shapes, the exception filter shapes, the auth guard layer (13), the
`ZodBodyPipe` (frozen `body.<field>` paths), category/industry business rules, and
the AES-256-GCM field encryption round-trip.

### Slicing the big modules

`user` (~4k lines) and `provider` (~5k lines) are ported in slices, not one pass:
their services depend on modules not yet ported (membership numbering,
subscription, notification, S3/files, onboarding drafts) and on each other.
**Slice 1 = the schema** (the data layer everything else needs), done for both and
registered so downstream modules can inject the model and indexes build at boot.
Slice 2 = read routes + response DTOs; slice 3 = write/onboarding + admin. The
raw mongoose schemas are copied verbatim (not rewritten with `@Prop`) so every
sub-schema, `select:false`, partial index, virtual, hook and static is preserved.

`common/http/zod-validation.pipe.ts` (`ZodBodyPipe`) ports the `validate`
middleware: it wraps the body as `{ body: value }` before parsing so the frozen
`"body.<field>"` error paths are preserved. Apply per route:
`@Body(new ZodBodyPipe(schema))`.

## Module port status (26)

Order follows the plan; simple/leaf modules first, better-auth-dependent and
high-invariant modules later. `@Public` leaf modules can land before the auth
guard; everything else waits on the **better-auth port** (the next platform step).

| # | Module | Status | Notes |
|---|---|---|---|
| — | platform (config, envelope, filter, health) | ✅ done | |
| 1 | currency | ✅ done | 1 public route; rate cache + fallback ported |
| — | **better-auth port** (AuthGuard · RolesGuard · @CurrentUser · @Roles · toNodeHandler · /api/me) | ✅ done | global default-deny; role-OR-accountType; 13 guard tests. See "Auth platform" below |
| 2 | category | ✅ done | 7 routes; optional-auth list, provider sub-cat, admin CRUD, PUT/PATCH alias; ZodBodyPipe |
| 3 | industry | ✅ done | 5 routes; admin CRUD, PUT/PATCH alias; delete-ref check via provider-collection seam |
| — | **counter** (building block) | ✅ done | atomic `nextSequence` (global CounterModule); membership/invoice/booking consume it |
| — | **membership** (building block) | ✅ done | `generateMembershipNo` (countries-list ISO2, per-role counter, industry-code suffix); 8 tests |
| — | **files / S3** (building block) | ✅ done | `FileStorageService` (private bucket, per-owner keys, public namespace, streaming read) + `GET /api/v1/files/*` proxy; 8 tests |
| — | **notification publisher** (building block) | ✅ done | `NotificationPublisherService` → BullMQ `notification` queue (recipient enrichment, priority, idempotency-jobId, admin fan-out); wired into better-auth side-effects; 4 tests |
| 4 | presence | ✅ ported (pass 1) | 2 routes; TTL index; typecheck+build verified |
| 5 | files | ✅ done | see building block above |
| 6 | user | 🔶 slice 1/3 | **schema done**; membership + files building blocks now available. Service+controller (~3k lines, shadowed admin routes §1.4) still needs subscription + notification |
| 7 | provider | 🔶 slice 1/3 | **schema done**; membership + files now available. Service+controller (~3k lines, shadowed admin route, payout mounted FIRST) still needs subscription + notification |
| 8 | payout | ✅ ported (pass 2, hand-recovered) | mounted /providers first; Payment ref-seam replaces the mongoose.model("Payment") trap (plan §1.5) |
| 9 | subscription | 🔶 slice 1/2 | **seeding done** (Subscription/PlanMaster/BillingHistory models · `assignFreeSubscription` · slug sync · `syncFreePlanForAccountType`; 5 tests). Stripe checkout/upgrade/downgrade/cancel/renew + controller deferred (needs sago-payment lib) |
| 10 | service | ✅ ported (pass 2, hand-recovered) | registers real ServiceListing model (retires pass-1 servicelistings seams); Provider/User/Currency/Files deps wired |
| 11 | booking | ✅ ported (pass 3) | 19/19 routes; real Booking+SlotCapacity models; race-to-pay atomic counters verbatim; retires booking seams |
| 12 | calendar | 🔶 ported (pass 1) | 8 routes; **booking seam** (slot availability reads raw collections until booking lands) |
| 13 | enrollment | ✅ ported (pass 2) | 11 routes; ServiceListing ref-seam (until service lands); shadowed admin order preserved |
| 14 | proposal | ✅ ported (pass 1) | seams for unported refs |
| 15 | custom-request | ✅ ported (pass 1) | upload path; seams noted |
| 16 | message | ✅ ported (pass 1) | Conversation model now available (unblocks user getProfileByUserId) |
| 17 | payment | ✅ ported (pass 3) | 26/26 routes; real Payment model; payment-gateway client to sago-payment |
| 18 | invoice | 🔶 ported (pass 1) | 6 routes; **payment/booking ref seam** (loose strict:false schemas until those land) |
| 19 | ratings | 🔶 ported (pass 1) | 16 routes; servicelistings/bookings seams; wired to IncentiveTriggers |
| 20 | complaint | 🔶 ported (pass 1) | 18 routes; booking + audit-log seams |
| 21 | incentive (+redemptions) | ✅ ported (pass 1) | 17 files, 2 controllers; exports IncentiveTriggersService |
| 22 | referral | 🔶 ported (pass 1) | 16 files; incentive + audit seams |
| 23 | marketing | 🔶 PARTIAL (pass 8) | 32/76 routes; subscriber lifecycle, contacts, segments, suppressions, settings, SES webhook and sender-identity registry/SES verification are complete; campaigns/templates/imports/dashboard/CRM-sync remain |
| 24 | admin | 🔶 PARTIAL (pass 3) | ~10/24 routes (dashboard/search/settings/audit/inactive/cascade-delete); several admin queries still missing |
| 25 | internal | ✅ ported (pass 2, hand-recovered) | 9 service-token callbacks (payment/subscription/refund/dispute); Payment/Booking/CheckoutIntent seams; race-to-pay slot-finalize seam |
| 26 | test-upload | ✅ ported (pass 2) | 1 route; conditional-mount via guard; timing-safe secret check |

## Auth platform (better-auth)

The guard layer every authenticated module consumes is built and tested:

- **`AuthGuard`** (global) — one guard covering both `require-auth` and
  `optional-auth`: a route is protected unless it carries `@Public()`; a public
  route still attaches `req.authUser` when a session exists but never rejects.
- **`RolesGuard`** (global) — `@Roles('admin', …)` matched against the user's
  `role` **OR** `accountType` (each defaulting to `"user"`) — the exact rule from
  `require-role.middleware.ts`, with the custom-message variant preserved.
- **`@CurrentUser()`** — returns `req.authUser` (the object the 240 backend call
  sites read), or a single field via `@CurrentUser('id')`.
- **better-auth instance** — built from the live Mongoose connection's MongoClient
  (same adapter the backend borrowed), same `session`, `user.additionalFields`,
  `emailAndPassword`, `socialProviders`, `admin()` plugin. Mounted in `main.ts` as
  a RAW-stream handler before the JSON parser; `GET /api/me` ported.

Covered by 13 guard tests (accept/reject/`@Public`/role-vs-accountType/custom
message). Full-boot integration (real Mongo + a live session cookie) is deferred
to a supertest suite once a DB harness lands.

**Now wired** (`auth/real-auth-side-effects.ts`): verification email
(`ACCOUNT_VERIFIED`), reset email (`PASSWORD_RESET`) and free-plan seeding
(`onUserCreated` → `syncFreePlanForAccountType`) all fire — the notification
publisher and subscription seeding are ported.

**Still deferred, and marked in code (not silently dropped):**

| Deferred | Where | Wires in with |
|---|---|---|
| `touchActivity` (throttled last-activity) | `real-auth-side-effects.ts` no-op | user-activity module |
| `assertOfficialOrganisationEmail` (org-domain sign-up gate) | `real-auth-side-effects.ts` no-op | identity org-email lib |
| Two sign-up **validation** plugins (password-is-identity, latest-link-only, org email) | `better-auth.factory.ts` header note | identity module |
| `csrfProtection` middleware on `/api/auth` + `/api/v1` | `main.ts` note | a `common/security` CSRF port (better-auth origin-check active meanwhile) |
| `POST /api/auth/update-account-type` | — | later subscription slice |

These do NOT affect session or role resolution, which is why every module below
can now be ported on top of a complete guard layer.

## How to port the next module (the repeatable recipe)

1. Read `sago-mente-backend/src/modules/<m>/` and its row(s) in the route inventory.
2. Create `modules/<m>/{api,application,domain,infrastructure,dto}` per plan §3.
   - controller: DTO in, marker out; **never** import a schema (plan rule 1).
   - service: business logic verbatim; returns a response DTO (rule 2).
   - repository only where it earns it (rule 4); else inject the model.
3. Copy route paths/methods/order EXACTLY — including any shadowed-route order (§1.4).
4. Add the module to `app.module.ts` and any env to `config/env.schema.ts`.
5. Add a supertest suite asserting the frozen responses; `npm test` must stay green.
6. Tick the row above.

## Running

```bash
cp .env.example .env      # MONGODB_DB_NAME has no default — boot fails without it
npm install
npm run start:dev
npm test
```
