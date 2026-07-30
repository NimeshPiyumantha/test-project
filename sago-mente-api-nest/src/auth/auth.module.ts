import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import type { Env } from '../config/env.schema';
import { AUTH_INSTANCE, SESSION_RESOLVER } from '../common/auth/session.types';
import { AuthGuard } from '../common/auth/auth.guard';
import { RolesGuard } from '../common/auth/roles.guard';
import { AUTH_SIDE_EFFECTS, type AuthSideEffects } from './auth-side-effects';
import { RealAuthSideEffects } from './real-auth-side-effects';
import { createAuth } from './better-auth.factory';
import { BetterAuthSessionResolver } from './better-auth-session.resolver';
import { NotificationModule } from '../modules/notification/notification.module';
import { SubscriptionModule } from '../modules/subscription/subscription.module';

/**
 * Wires better-auth into sago-api and registers the global guards.
 *
 * Guard order matters: AuthGuard runs first (attaches req.authUser), RolesGuard
 * second (reads it). Registered globally, so a route is protected unless it
 * carries `@Public()` — the default-deny posture from the plan (§2.4).
 *
 * The AUTH_INSTANCE is built from the live Mongoose connection's underlying
 * MongoClient — the same "adapter borrowed from the mongoose client" the backend
 * used, so better-auth and the app share one connection and one database.
 */
@Global()
@Module({
  imports: [NotificationModule, SubscriptionModule],
  providers: [
    // Real side-effects: verification/reset emails + free-plan seeding now fire.
    { provide: AUTH_SIDE_EFFECTS, useClass: RealAuthSideEffects },

    {
      provide: AUTH_INSTANCE,
      inject: [getConnectionToken(), ConfigService, AUTH_SIDE_EFFECTS],
      useFactory: (
        connection: Connection,
        config: ConfigService<Env, true>,
        sideEffects: AuthSideEffects,
      ) => {
        const dbName = config.get('MONGODB_DB_NAME', { infer: true });
        const db = connection.getClient().db(dbName);

        const mode = config.get('USE_SECURE_COOKIES', { infer: true });
        const baseURL = config.get('BETTER_AUTH_URL', { infer: true });
        const useSecureCookies =
          mode === 'true'
            ? true
            : mode === 'false'
              ? false
              : baseURL.startsWith('https://');

        return createAuth(
          db,
          {
            secret: config.get('BETTER_AUTH_SECRET', { infer: true }),
            baseURL,
            clientUrls: config.get('CLIENT_URL', { infer: true }),
            cookieDomain: config.get('COOKIE_DOMAIN', { infer: true }),
            useSecureCookies,
            google: {
              clientId: config.get('GOOGLE_CLIENT_ID', { infer: true }),
              clientSecret: config.get('GOOGLE_CLIENT_SECRET', { infer: true }),
            },
          },
          sideEffects,
        );
      },
    },

    { provide: SESSION_RESOLVER, useClass: BetterAuthSessionResolver },

    // Global guards — order is load-bearing (auth before roles).
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AUTH_INSTANCE, SESSION_RESOLVER],
})
export class AuthModule {}
