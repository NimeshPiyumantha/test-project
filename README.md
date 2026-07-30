# sago-mente-nest — the new architecture

Everything NestJS lives here. The Express services stay where they are, one
directory up, untouched and still running, until each is decommissioned.

**Polyrepo.** Each directory below is its own git repository with its own
`package.json` and its own deploy. They sit under one parent folder for
convenience only — nothing here is a workspace, and no build step crosses a
repo boundary.

```
sago-mente-nest/
├── sago-security/                        @sago/security  — published package
├── sago-contracts/                       @sago/contracts — published package
├── sago-mente-notification-service-nest/ sago-notification
├── sago-mente-payment-gateway-nest/      sago-payment
├── sago-mente-gateway-nest/              sago-gateway
├── sago-mente-api-nest/                  sago-api (conversion in progress)
└── infra/docker/                         mongo · redis · rabbitmq for local dev
```

`sago-mente-api-nest/` is the active port of `sago-mente-backend` (26 modules,
420 routes). All module shells are present; the large modules are being completed
in behaviour-frozen slices. See its README for the route ledger.

**As-built docs for the two converted backends:** `docs/SAGO-BE-Conversion.md`
(status, module maps, flows, Express→Nest mapping, what is deliberately deferred)
and `docs/SAGO-BE-Conversion.drawio` (editable — topology + each service's
internals).

## Current state

| Repo | Typecheck | Tests | Vulnerabilities |
|---|---|---|---|
| `sago-security` | ✅ | — | 0 |
| `sago-contracts` | ✅ | — | 0 |
| `sago-mente-notification-service-nest` | ✅ | 28 | 0 |
| `sago-mente-payment-gateway-nest` | ✅ | 41 unit + 5 e2e | 0 |
| `sago-mente-gateway-nest` (sago-gateway) | ✅ | 22 unit + 6 e2e | 0 |
| `sago-mente-api-nest` (sago-api) | ✅ | 100 | 0 | **in progress** — all 26 module shells are present; several large modules remain partial; see its README |

**Migration progress (architecture doc §6):** steps 3–5 complete (payment,
notification, gateway). Step 6+ — the `sago-api` port of `sago-mente-backend` — is
underway: the platform layer (config, Mongo, Redis, the frozen response envelope +
exception filter, health), the **better-auth guard layer** (AuthGuard · RolesGuard
· @CurrentUser, global default-deny, role-OR-accountType), the **ZodBodyPipe**
(reused zod schemas, frozen error paths) and the **currency · category · industry**
modules are ported and tested. Per-module status and deferred auth side-effects
live in `sago-mente-api-nest/README.md`.

## The two shared packages

`@sago/security` and `@sago/contracts` are the only code shared between
services. Everything else is owned by exactly one repo.

They ship **factories, not fixed implementations**, because the two services'
wire contracts genuinely differ and both are already deployed:

| | notification | payment |
|---|---|---|
| Service token | `X-API-Key` | `Authorization: Bearer` |
| Wrong token | 401 `Invalid API key` | 403 `Invalid service token` |
| Error body | `{success:false,error:{code,message}}` | `{error:"..."}` |

So `createServiceTokenGuard({transport, messages})` and
`createHttpExceptionFilter({format})` take the contract as a parameter, and each
service composes its own in a short `src/common/security.ts`. A single hardcoded
guard would have silently broken one of the two callers — the exact failure a
shared security package is meant to prevent.

### Consuming them locally

Installed from a packed tarball, not a `file:` link:

```bash
cd sago-security && npm run build && npm pack
cd ../sago-mente-notification-service-nest
npm install ../sago-security/sago-security-1.0.0.tgz
```

This is deliberate. A `file:` link resolves the package's **own** dev copy of
`@nestjs/core`, so `Reflector` becomes a different class than the consumer's and
DI fails at runtime with a confusing "can't resolve dependencies". A tarball
installs no devDependencies, which is also how a registry install behaves — so
local dev matches production instead of diverging from it.

### When these are published

Move to GitHub Packages (`publishConfig` is already set) and pin an **exact**
version in each service — never `^` or `~`. A guard that changes behaviour
during an unrelated `npm install` is the failure that pinning avoids; the bump
should arrive as a reviewable PR.

**The cost of polyrepo, stated plainly:** a security fix is not one PR. It is
patch `@sago/security` → publish → bump each service → N PRs → N deploys. Budget
for that, and keep the package small enough that it stays rare. If the
bump-and-deploy dance starts getting skipped, that is the signal the monorepo
was the right call after all.

## Local infrastructure

```bash
docker compose -f infra/docker/docker-compose.dev.yml up -d
```

Mongo, Redis (`noeviction` — evicting a BullMQ key is losing a job) and
RabbitMQ. RabbitMQ is running but **unused**: every queue is still BullMQ on
Redis under its original name. It is here so the topology is real when the first
service needs it, not so it gets used prematurely.

## Rules

- A lib never imports from a service.
- `@sago/contracts` is the only cross-service coupling that is allowed.
- No service reads another service's database.
- Queue names, collection names, routes and response shapes are frozen during
  the migration.
- Only `config/` reads `process.env`; everything else injects `ConfigService`.
# test-project
# test-project
