/**
 * Boots the real gateway (the exact configureEdge chain from bootstrap.ts) and
 * exercises it end to end. No live upstreams and no Redis are required: rate
 * limiting is disabled via env, and the API upstream deliberately points at a
 * dead port so the proxy's error path returns 502.
 */
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

// Env must be set BEFORE AppModule is imported — ConfigModule validates at init.
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_DISABLED = 'true';
process.env.REDIS_URL = 'redis://127.0.0.1:6399';
process.env.API_UPSTREAM_URL = 'http://127.0.0.1:59999'; // nothing listens here
process.env.PAYMENT_UPSTREAM_URL = 'http://127.0.0.1:59998';
process.env.CORS_ORIGINS = 'http://localhost:3000';
process.env.LOG_LEVEL = 'silent';

import { AppModule } from '../src/app.module';
import { configureEdge } from '../src/bootstrap';

describe('sago-gateway (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      bufferLogs: true,
    });
    configureEdge(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers its own liveness probe without proxying', async () => {
    const res = await request(app.getHttpServer()).get('/__gateway/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('mints and echoes a correlation id on every request', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/anything');
    expect(res.headers['x-correlation-id']).toBeDefined();
    expect(res.headers['x-correlation-id'].length).toBeGreaterThan(0);
  });

  it('honours an inbound correlation id', async () => {
    const res = await request(app.getHttpServer())
      .get('/__gateway/health')
      .set('x-correlation-id', 'client-supplied-123');
    expect(res.headers['x-correlation-id']).toBe('client-supplied-123');
  });

  it('returns 502 with the standard envelope when the upstream is unreachable', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/bookings');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      success: false,
      message: 'Upstream service is unavailable.',
    });
  });

  it('reflects an allow-listed CORS origin and short-circuits preflight', async () => {
    const res = await request(app.getHttpServer())
      .options('/api/v1/bookings')
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(
      'http://localhost:3000',
    );
  });

  it('does not reflect a non-allow-listed origin', async () => {
    const res = await request(app.getHttpServer())
      .get('/__gateway/health')
      .set('Origin', 'http://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
