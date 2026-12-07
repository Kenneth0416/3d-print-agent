import { afterAll, beforeAll, expect, it } from 'vitest';
import { setup, type TestEnv } from './helpers.js';

let t: TestEnv;
beforeAll(async () => (t = await setup({ RATE_LIMIT: '1' })));
afterAll(async () => t.close());

it('rate-limits login attempts', async () => {
  let last;
  for (let i = 0; i < 11; i++) {
    last = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@example.com', password: 'nopenope' } });
  }
  expect(last!.statusCode).toBe(429);
  expect(last!.json().error.code).toBe('rate_limited');
});

it('does not trust client-supplied X-Forwarded-For from a non-proxy peer', async () => {
  const r = await t.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '203.0.113.9',
    headers: { 'x-forwarded-for': '198.51.100.1' },
    payload: { email: 'x@example.com', password: 'nopenope' },
  });
  expect(r.statusCode).toBe(401);
  let last;
  for (let i = 0; i < 10; i++) {
    last = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '203.0.113.9',
      headers: { 'x-forwarded-for': `198.51.100.${i + 2}` },
      payload: { email: 'x@example.com', password: 'nopenope' },
    });
  }
  expect(last!.statusCode).toBe(429);
});
