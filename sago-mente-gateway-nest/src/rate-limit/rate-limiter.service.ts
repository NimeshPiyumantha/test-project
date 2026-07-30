import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../redis/redis.module';

export interface RateLimitDecision {
  allowed: boolean;
  /** Requests remaining in the current window. */
  remaining: number;
  /** Configured ceiling for the window. */
  limit: number;
  /** Seconds until the window resets. */
  resetSeconds: number;
}

/**
 * Redis-backed fixed-window rate limiter (architecture doc §3, L1 — "rate limit
 * per-IP + per-user"). Fixed-window is chosen over a sliding log because it is
 * two commands and O(1) memory per key, which is the right trade at the edge
 * where the limiter itself must never become the bottleneck.
 *
 * The counter is incremented first and the TTL set only on the first hit of a
 * window (INCR returning 1), so a burst cannot keep pushing the expiry out.
 */
@Injectable()
export class RateLimiterService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /**
   * @param key      the principal bucket (e.g. `ip:1.2.3.4` or `sid:<hash>`)
   * @param limit    max requests per window
   * @param windowMs window length in milliseconds
   */
  async hit(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitDecision> {
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
    const redisKey = `rl:${key}`;

    const count = await this.redis.incr(redisKey);
    if (count === 1) {
      await this.redis.expire(redisKey, windowSeconds);
    }

    let ttl = await this.redis.ttl(redisKey);
    // -1 = key exists with no expiry (the expire lost a race); repair it.
    if (ttl < 0) {
      await this.redis.expire(redisKey, windowSeconds);
      ttl = windowSeconds;
    }

    const remaining = Math.max(0, limit - count);
    return {
      allowed: count <= limit,
      remaining,
      limit,
      resetSeconds: ttl,
    };
  }
}
