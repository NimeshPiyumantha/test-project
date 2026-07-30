import { RateLimiterService } from './rate-limiter.service';

/**
 * Minimal in-memory Redis fake covering just INCR / EXPIRE / TTL — enough to
 * exercise the fixed-window logic deterministically, no real Redis needed.
 */
class FakeRedis {
  private counts = new Map<string, number>();
  private ttls = new Map<string, number>();

  async incr(key: string): Promise<number> {
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return next;
  }
  async expire(key: string, seconds: number): Promise<number> {
    this.ttls.set(key, seconds);
    return 1;
  }
  async ttl(key: string): Promise<number> {
    if (!this.counts.has(key)) return -2;
    return this.ttls.get(key) ?? -1;
  }
  /** test helper — drop the expiry to simulate the -1 race. */
  clearTtl(key: string): void {
    this.ttls.delete(key);
  }
}

describe('RateLimiterService', () => {
  let redis: FakeRedis;
  let svc: RateLimiterService;

  beforeEach(() => {
    redis = new FakeRedis();
    svc = new RateLimiterService(redis as never);
  });

  it('allows up to the limit, then blocks', async () => {
    const results: Awaited<ReturnType<RateLimiterService['hit']>>[] = [];
    for (let i = 0; i < 4; i++) {
      results.push(await svc.hit('ip:1.2.3.4', 3, 60_000));
    }
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3].limit).toBe(3);
  });

  it('sets the TTL only on the first hit of a window', async () => {
    const expireSpy = jest.spyOn(redis, 'expire');
    await svc.hit('ip:a', 10, 60_000);
    await svc.hit('ip:a', 10, 60_000);
    await svc.hit('ip:a', 10, 60_000);
    // Once for the first hit (count===1); the TTL-repair path is not triggered.
    expect(expireSpy).toHaveBeenCalledTimes(1);
  });

  it('repairs a missing expiry (the -1 race) instead of leaking a key forever', async () => {
    await svc.hit('ip:b', 10, 30_000);
    redis.clearTtl('rl:ip:b'); // simulate INCR succeeding but EXPIRE being lost
    const d = await svc.hit('ip:b', 10, 30_000);
    expect(d.resetSeconds).toBe(30);
  });

  it('reports resetSeconds from the window length', async () => {
    const d = await svc.hit('ip:c', 5, 15_000);
    expect(d.resetSeconds).toBe(15);
  });

  it('keeps separate buckets independent', async () => {
    await svc.hit('ip:x', 1, 60_000);
    const blockedX = await svc.hit('ip:x', 1, 60_000);
    const freshY = await svc.hit('ip:y', 1, 60_000);
    expect(blockedX.allowed).toBe(false);
    expect(freshY.allowed).toBe(true);
  });
});
