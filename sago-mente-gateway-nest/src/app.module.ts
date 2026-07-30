import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';

import { validateEnv } from './config/env.schema';
import { loggerFactory } from './config/logger.config';
import { RedisModule } from './redis/redis.module';
import { RateLimiterService } from './rate-limit/rate-limiter.service';

/**
 * The gateway is deliberately thin. It has NO controllers, NO database, and NO
 * domain modules — everything it does (helmet, CORS, correlation-id, rate limit,
 * proxy, health) is an ordered Express middleware chain wired in main.ts from the
 * providers here. AppModule exists to give those pieces DI: validated config, the
 * pino logger, the Redis connection and the rate limiter.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv, // the ONLY process.env read; invalid config fails boot
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: loggerFactory,
    }),
    RedisModule,
  ],
  providers: [RateLimiterService],
  exports: [RateLimiterService],
})
export class AppModule {}
