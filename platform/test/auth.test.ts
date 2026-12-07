import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRemoteJWKSet, jwtVerify, createLocalJWKSet } from 'jose';
import { register, setup, type TestEnv } from './helpers.js';

let t: TestEnv;
beforeAll(async () => (t = await setup()));
afterAll(async () => t.close());

describe('accounts', () => {
  it('registers, rejects duplicates, logs in with email or handle', async () => {
    const s = await register(t.app, 'alice');
    expect(s.user.handle).toBe('alice');
    expect(s.user.role).toBe('user');
    const dup = await t.app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'ALICE@example.com', password: 'xxxxxxxx', handle: 'other' } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('email_taken');
    const dupH = await t.app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'z@example.com', password: 'xxxxxxxx', handle: 'Alice' } });
    expect(dupH.json().error.code).toBe('handle_taken');

    const bad = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'alice@example.com', password: 'nope' } });
    expect(bad.statusCode).toBe(401);
    for (const id of ['alice@example.com', 'alice']) {
      const ok = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: id, password: 'correct horse battery' } });
      expect(ok.statusCode).toBe(200);
      expect(ok.cookies.find((c) => c.name === 'forma_rt')?.httpOnly).toBe(true);
    }
  });

  it('validates input', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'nope', password: 'short', handle: 'a b' } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('validation_error');
    expect(r.json().error.details.length).toBe(3);
  });

  it('issues ES256 JWTs verifiable via JWKS', async () => {
    const s = await register(t.app, 'jwks_user');
    const jwks = (await t.app.inject({ url: '/.well-known/jwks.json' })).json();
    const { payload, protectedHeader } = await jwtVerify(s.token, createLocalJWKSet(jwks), { issuer: 'forma-platform', audience: 'forma' });
    expect(protectedHeader.alg).toBe('ES256');
    expect(payload.sub).toBe(s.user.id);
    expect(payload.handle).toBe('jwks_user');
    void createRemoteJWKSet;
  });

  it('rotates refresh tokens and revokes on reuse', async () => {
    const s = await register(t.app, 'rot');
    const r1 = await t.app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { forma_rt: s.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const next = r1.json().refreshToken;
    expect(next).not.toBe(s.refreshToken);
    // reuse old token → session revoked
    const reuse = await t.app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: s.refreshToken } });
    expect(reuse.statusCode).toBe(401);
    const after = await t.app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: next } });
    expect(after.statusCode).toBe(401);
  });

  it('logout revokes the session', async () => {
    const s = await register(t.app, 'bye');
    const r = await t.app.inject({ method: 'POST', url: '/api/auth/logout', cookies: { forma_rt: s.refreshToken } });
    expect(r.statusCode).toBe(204);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: s.refreshToken } })).statusCode).toBe(401);
  });

  it('verifies email via emailed token', async () => {
    const s = await register(t.app, 'verify_me');
    const mail = t.ctx.mailer.outbox.find((m) => m.to === 'verify_me@example.com')!;
    const token = /token=([\w-]+)/.exec(mail.text)![1];
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token } })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/me', headers: s.h })).json().emailVerified).toBe(true);
    // single use
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token } })).statusCode).toBe(400);
  });

  it('resets password and signs out everywhere', async () => {
    const s = await register(t.app, 'forgetful');
    const unknown = await t.app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'nobody@example.com' } });
    expect(unknown.statusCode).toBe(204);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/password/forgot', payload: { email: 'forgetful@example.com' } })).statusCode).toBe(204);
    const mail = t.ctx.mailer.outbox.filter((m) => m.to === 'forgetful@example.com').at(-1)!;
    expect(mail.text).toContain('http://app.test/reset-password?token=');
    const token = /token=([\w-]+)/.exec(mail.text)![1];
    const r = await t.app.inject({ method: 'POST', url: '/api/auth/password/reset', payload: { token, password: 'new password 123' } });
    expect(r.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/refresh', payload: { refreshToken: s.refreshToken } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'forgetful', password: 'new password 123' } })).statusCode).toBe(200);
  });

  it('profile: update, handle conflicts, change password, sessions, public profile', async () => {
    const a = await register(t.app, 'prof');
    await register(t.app, 'taken_handle');
    const p = await t.app.inject({ method: 'PATCH', url: '/api/me', headers: a.h, payload: { displayName: '小明', bio: '做打印件' } });
    expect(p.json().displayName).toBe('小明');
    expect((await t.app.inject({ method: 'PATCH', url: '/api/me', headers: a.h, payload: { handle: 'taken_handle' } })).statusCode).toBe(409);
    expect((await t.app.inject({ method: 'POST', url: '/api/me/password', headers: a.h, payload: { currentPassword: 'wrong', newPassword: 'abcdefgh1' } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/me/password', headers: a.h, payload: { currentPassword: 'correct horse battery', newPassword: 'abcdefgh1' } })).statusCode).toBe(200);
    const sessions = (await t.app.inject({ url: '/api/me/sessions', headers: a.h })).json().items;
    expect(sessions.some((s: { current: boolean }) => s.current)).toBe(true);
    const pub = (await t.app.inject({ url: '/api/users/prof' })).json();
    expect(pub).toMatchObject({ handle: 'prof', displayName: '小明', stats: { publishedWorks: 0 } });
    expect(pub.email).toBeUndefined();
  });

  it('requires auth and rejects garbage tokens', async () => {
    expect((await t.app.inject({ url: '/api/me' })).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/me', headers: { authorization: 'Bearer abc' } })).statusCode).toBe(401);
  });

  it('ADMIN_EMAILS get admin role', async () => {
    const s = await register(t.app, 'boss', 'admin@example.com');
    expect(s.user.role).toBe('admin');
  });

  it('deletes account with confirmation', async () => {
    const s = await register(t.app, 'leaver');
    expect((await t.app.inject({ method: 'DELETE', url: '/api/me', headers: s.h, payload: { confirmHandle: 'nope', password: 'correct horse battery' } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'DELETE', url: '/api/me', headers: s.h, payload: { confirmHandle: 'leaver', password: 'correct horse battery' } })).statusCode).toBe(204);
    expect((await t.app.inject({ url: '/api/users/leaver' })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/api/me', headers: s.h })).statusCode).toBe(401);
  });
});

describe('oauth', () => {
  let o: TestEnv;
  beforeAll(async () => {
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
      if (url.includes('access_token')) return json({ access_token: 'gh-token' });
      if (url.endsWith('/user')) return json({ id: 42, login: 'octo', name: 'Octo Cat' });
      if (url.endsWith('/user/emails')) return json([{ email: 'octo@example.com', primary: true, verified: true }]);
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    o = await setup({ GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'sec' }, fakeFetch);
  });
  afterAll(async () => o.close());

  it('github login creates an account and a session', async () => {
    expect((await o.app.inject({ url: '/api/auth/oauth/providers' })).json().providers).toEqual(['github']);
    const start = await o.app.inject({ url: '/api/auth/oauth/github/start?redirect=/works' });
    expect(start.statusCode).toBe(302);
    const loc = new URL(start.headers.location as string);
    expect(loc.host).toBe('github.com');
    const state = loc.searchParams.get('state')!;
    const stateCookie = start.cookies.find((c) => c.name === 'forma_oauth')!.value;

    const bad = await o.app.inject({ url: `/api/auth/oauth/github/callback?code=x&state=wrong`, cookies: { forma_oauth: stateCookie } });
    expect(bad.headers.location).toContain('oauth_error=bad_state');

    const cb = await o.app.inject({ url: `/api/auth/oauth/github/callback?code=x&state=${state}`, cookies: { forma_oauth: stateCookie } });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe('http://app.test/works');
    const rt = cb.cookies.find((c) => c.name === 'forma_rt')!.value;
    const r = await o.app.inject({ method: 'POST', url: '/api/auth/refresh', cookies: { forma_rt: rt } });
    expect(r.json().user).toMatchObject({ handle: 'octo', email: 'octo@example.com', emailVerified: true, hasPassword: false });
  });
});
