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
