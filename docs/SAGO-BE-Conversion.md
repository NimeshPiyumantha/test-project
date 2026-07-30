# SAGO Mente — Backend Conversion to NestJS (delivered state)

**Scope:** the four backends currently converted or actively converting from
Express to NestJS under `sago-mente-nest/`.
**Companion:** `SAGO-BE-Conversion.drawio` (editable, same folder) — as-built
diagrams of both services.
**Target reference:** `../../docs/SAGO-NestJS-Target-Architecture.md` (the 7-service
end-state this is the first two steps of).

> This document describes what **is built**, not what is planned. The detailed
> route-level ledger for the active domain-backend conversion lives in
> `../sago-mente-api-nest/README.md`.

---

## 1. What was converted

| Express service (untouched, one level up) | → NestJS service (here) | Role | Port |
|---|---|---|---|
| `sago-mente-notification-service/` | `sago-mente-notification-service-nest/` → **sago-notification** | email · in-app · push delivery | 4001 |
| `sago-mente-payment-gateway/` | `sago-mente-payment-gateway-nest/` → **sago-payment** | Stripe integration | 4002 |
| edge routes from the original deployment | `sago-mente-gateway-nest/` → **sago-gateway** | edge routing · throttling · request hardening | 4003 |
| `sago-mente-backend/` | `sago-mente-api-nest/` → **sago-api** | domain backend (active incremental port) | 4000 |

Two shared packages back them, and nothing else crosses a service boundary:

| Package | Purpose |
|---|---|
| `@sago/contracts` (`sago-contracts/`) | zod schema + inferred type per cross-service payload. Producer validates on publish, consumer on receive. The **only** allowed coupling. |
| `@sago/security` (`sago-security/`) | guards, exception filter, redaction, zod pipe — as **factories**, because the two services' wire contracts genuinely differ (see §5). |

**Polyrepo, backends separate.** Each directory is its own deployable — own
`package.json`, own lockfile, own `Dockerfile`, own CI, own deploy cadence. They
share source through the two published packages only; neither reads the other's
database, and neither imports the other's source.

---

## 2. Verified status (as of this delivery)

| Repo | Typecheck | Tests | Prod-dep vulns | Docker | CI |
|---|---|---|---|---|---|
| `sago-contracts` | ✅ | — | 0 | n/a (library) | — |
| `sago-security` | ✅ | — | 0 | n/a (library) | — |
| `sago-mente-notification-service-nest` | ✅ | **28 pass** (4 suites) | 0 | Dockerfile added † | `ci.yml` added |
| `sago-mente-payment-gateway-nest` | ✅ | **41 pass** (6 suites) | 0 | Dockerfile added † | `ci.yml` added |
| `sago-mente-gateway-nest` | ✅ | **22 unit + 6 e2e** | 0 | present | present |
| `sago-mente-api-nest` | ✅ | **100 pass** (17 suites) | 0 | pending final conversion | pending final conversion |

Typecheck, tests and audit were re-run and confirmed during this delivery.

† **Docker images are written but not build-verified in the delivery
environment** (no Docker daemon was available there). The Dockerfiles are
multi-stage, run as a non-root `app` user, strip `npm`/`npx` from the runtime
image, and are polyrepo-tarball-aware — but a `docker build` should be run in CI
or locally before first deploy. See §6.

---

## 3. Services as built

Both follow the pragmatic three-layer shape from the target doc §4.2 —
`controller → service → repository → schema` — and both enforce the same three
rules:

1. **A controller never imports a schema or a Mongoose model.** Only
   `*.repository.ts` touches a model.
2. **A service never returns a Mongoose document** — a response DTO leaves the
   service.
3. **Cross-module access goes through the other module's exported service**,
   never `mongoose.model('X')`.

### 3.1 sago-notification

```
src/
  main.ts            helmet · CORS allow-list (never '*') · 1mb body cap · Swagger (/api-docs)
  worker.ts          standalone worker entrypoint — no HTTP surface, so no guard applies
  app.module.ts      APP_GUARD ServiceTokenGuard + ThrottlerGuard · APP_FILTER · APP_INTERCEPTOR
  config/            the ONLY place that reads process.env — env.schema (zod, fail-fast),
                     database.config (dbName ALWAYS explicit — the P0 fix), queue, logger
  channels/          email · in-app · push adapters + the CHANNEL_ADAPTERS registry
  redis/             shared ioredis connection · rate limiter · idempotency
  workers/           notification.processor (validates the contract on receive)
                     notification-dlq.processor  ← NEW: the DLQ had no consumer at all
  modules/           notification · preference · template · delivery-log · internal · admin · health
```

**Auth posture** — a route is protected unless it says `@Public()`:

| Surface | Guard | Caller |
|---|---|---|
| `POST /api/internal/notifications/*` | ServiceTokenGuard (`X-API-Key`) | sago-api |
| `GET/PATCH /api/notifications/*`, `/api/preferences`, `/api/devices` | `@Public()` + UserIdentityGuard (`x-user-id`) | clients, via gateway |
| `GET /api/admin/*` | ServiceTokenGuard | sago-api / ops |
| `GET /health` | `@Public()` | load balancer |

### 3.2 sago-payment

```
src/
  main.ts            helmet · body parsing ORDER (raw for /webhooks, JSON elsewhere) · opt-in CORS · Swagger (/docs)
  app.module.ts      APP_PIPE ZodValidationPipe · APP_FILTER · APP_GUARD ServiceTokenGuard + ThrottlerGuard
  config/            env.schema (zod + collectConfigWarnings — relaxed-but-loud) · database (dbName explicit)
  modules/
    stripe/          the Stripe client provider
    webhook/         controller → persist raw event → 200 → BullMQ processor  ← the resilience fix
    checkout · customer · transaction · refund · payment-method · subscription
    internal/        typed internal-callback client → sago-api /api/v1/internal/*
```

**Auth posture** — every `/api/v1/*` route requires the internal service token
(`Authorization: Bearer`) unless `@Public()`; `/webhooks/stripe` is `@Public()`
(verified by Stripe signature instead) and `@SkipThrottle` (a 429 to Stripe
becomes a retry storm).

---

## 4. The flows that matter

### 4.1 Notification send + DLQ (fixed)

```
sago-api ──POST /api/internal/notifications──▶ NotificationController
   └─ ServiceTokenGuard (X-API-Key)             └─ enqueue on BullMQ `notification`
                                                     (idempotencyKey → jobId, priority, scheduledAt→delay)
BullMQ `notification` ─▶ notification.processor
   ├─ validate against @sago/contracts on receive (drift → UnrecoverableError)
   ├─ resolveChannels (mandatory bypass · global off · category off · per-channel)
   ├─ fan out to email / in-app / push adapters, write delivery logs
   └─ exhausted attempts ─▶ BullMQ `notification-dlq` ─▶ notification-dlq.processor
                                                            └─ logs terminal failure at ERROR (NEW — was silent)
```

### 4.2 Payment webhook — persist, ack, then process (fixed)

```
Stripe ──POST /webhooks/stripe (raw body)──▶ WebhookController  [@Public, @SkipThrottle]
   ├─ verify signature against the raw Buffer
   ├─ persist the raw event (webhook-event collection, idempotent on event id)
   ├─ return 200 immediately
   └─ enqueue on BullMQ `stripe-webhooks` ─▶ webhook.processor
        └─ dispatch → internal-callback client → sago-api /api/v1/internal/*
           (payment.confirm · payment.failed · subscription.update · refund.complete · …)
```

The Express service processed the event *after* writing 200, so a mid-handler
crash lost it while Stripe believed it delivered. Persist-then-ack-then-queue
closes that (target doc §5).

---

## 5. Why `@sago/security` ships factories, not fixed guards

The two services were already deployed with **different** wire contracts, and the
migration rule is that behaviour does not change silently:

| | notification | payment |
|---|---|---|
| Service token header | `X-API-Key` | `Authorization: Bearer` |
| Wrong token | 401 `Invalid API key` | 403 `Invalid service token` |
| Error body | `{success:false,error:{code,message}}` | `{error:"..."}` |

So `createServiceTokenGuard({transport, messages})` and
`createHttpExceptionFilter({format})` take the contract as a parameter; each
service composes its own in a short `src/common/security.ts`. A single hardcoded
guard would have silently broken one of the two callers — exactly the failure a
shared security package exists to prevent.

---

## 6. Running, building, deploying

### Local
```bash
# infra (mongo · redis · rabbitmq — rabbitmq present but unused by design)
docker compose -f infra/docker/docker-compose.dev.yml up -d

# a service
cd sago-mente-notification-service-nest
cp .env.example .env         # MONGODB_DB_NAME has NO default — boot fails without it
npm install
npm run start:dev            # API + worker embedded
```

### Docker (polyrepo tarball layout)
Build context is the **parent** `sago-mente-nest/`, because the `@sago/*`
tarballs live in sibling folders (`file:../sago-contracts/…tgz`):
```bash
docker build -f sago-mente-notification-service-nest/Dockerfile -t sago-notification .
docker build -f sago-mente-payment-gateway-nest/Dockerfile      -t sago-payment      .
```
When `@sago/*` publish to GitHub Packages, drop the two sibling `COPY` lines, add
an `.npmrc` read-only token, and the context collapses back to the service dir.

### CI
`ci.yml` in each service runs **typecheck · test · build · audit**, and tests
**block** the merge — closing the target doc §2 P2 defect where all three Express
workflows ran `npm test … || true` and never failed a deploy on a red test.

---

## 7. What is deliberately NOT done yet

Per the target architecture's phased plan — listed so it is planned for, not
mistaken for missing work:

- **RabbitMQ is not wired.** Inter-service traffic stays on BullMQ/Redis under
  the original queue names until phase 2 (target doc §5, §8). RabbitMQ runs in
  `docker-compose.dev.yml` so the topology is real when the first service needs
  it — nothing uses it.
- **The gateway is built.** The domain backend (`sago-api`) is actively converting:
  all 26 module shells are wired, while user/provider/subscription/marketing/admin
  and several pass-1 seam modules still require completion. The exact stopping
  point is maintained in `sago-mente-api-nest/README.md`.
- **The transactional outbox / saga pattern is not present** — it is needed only
  once `sago-growth` turns the commission write into a cross-service saga
  (step 9). The two adapter services have no cross-service transactional
  invariant to protect.
- **Docker images unverified by build here** (§2 †) — build in CI before deploy.
- **Deploy pipelines** are the Express ones; the P1 plaintext-secrets fix
  (target doc §2 P1) is a pipeline change, out of scope for the code conversion.

---

## 8. Frozen during the migration (do not rename)

Queue names, collection names, HTTP routes and response bodies are unchanged from
the Express services — renaming any of them drops in-flight BullMQ jobs at cutover
or breaks the Next.js / Flutter clients. BullMQ queue names in play:
`notification`, `notification-dlq`, `payment-notifications`, `stripe-webhooks`
(the last is new — it did not exist in Express, so nothing is renamed).
