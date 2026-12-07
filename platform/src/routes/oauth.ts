import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { randomToken } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { startSession } from '../lib/sessions.js';
import { markEmailVerified } from '../lib/emailTokens.js';

interface Profile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string;
  login: string;
}
interface Provider {
  id: 'github' | 'google';
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  profile(ctx: Ctx, accessToken: string): Promise<Profile>;
}

const STATE_COOKIE = 'forma_oauth';

export function oauthProviders(ctx: Ctx): Provider[] {
  const c = ctx.cfg;
  const list: Provider[] = [];
  if (c.GITHUB_CLIENT_ID && c.GITHUB_CLIENT_SECRET) {
    list.push({
      id: 'github',
      clientId: c.GITHUB_CLIENT_ID,
      clientSecret: c.GITHUB_CLIENT_SECRET,
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      scope: 'read:user user:email',
      async profile(ctx, token) {
        const h = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'forma-platform' };
        const u = (await (await ctx.fetch('https://api.github.com/user', { headers: h })).json()) as { id: number; login: string; name: string | null };
        const emails = (await (await ctx.fetch('https://api.github.com/user/emails', { headers: h })).json()) as { email: string; primary: boolean; verified: boolean }[];
        const primary = Array.isArray(emails) ? (emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified)) : undefined;
        return { id: String(u.id), login: u.login, name: u.name ?? u.login, email: primary?.email ?? null, emailVerified: !!primary };
      },
    });
  }
  if (c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET) {
    list.push({
      id: 'google',
      clientId: c.GOOGLE_CLIENT_ID,
      clientSecret: c.GOOGLE_CLIENT_SECRET,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scope: 'openid email profile',
      async profile(ctx, token) {
        const u = (await (
          await ctx.fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { sub: string; email?: string; email_verified?: boolean; name?: string };
        const login = (u.email ?? 'user').split('@')[0]!;
        return { id: u.sub, email: u.email ?? null, emailVerified: !!u.email_verified, name: u.name ?? login, login };
      },
    });
  }
  return list;
}

const callbackUrl = (ctx: Ctx, p: string) => `${ctx.cfg.PUBLIC_URL}/api/auth/oauth/${p}/callback`;
const safeRedirect = (r: unknown) => (typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') ? r : '/');

function getProvider(ctx: Ctx, req: FastifyRequest) {
  const { provider } = req.params as { provider: string };
  const p = oauthProviders(ctx).find((x) => x.id === provider);
  if (!p) throw notFound('OAuth provider');
  return p;
}

export async function oauthStart(ctx: Ctx, req: FastifyRequest, reply: FastifyReply) {
  const p = getProvider(ctx, req);
  const { redirect } = req.query as { redirect?: string };
  const state = randomToken(24);
  reply.setCookie(STATE_COOKIE, JSON.stringify({ state, redirect: safeRedirect(redirect), p: p.id }), {
    httpOnly: true,
    secure: ctx.cfg.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/api/auth/oauth',
    maxAge: 600,
  });
  const u = new URL(p.authorizeUrl);
  u.searchParams.set('client_id', p.clientId);
  u.searchParams.set('redirect_uri', callbackUrl(ctx, p.id));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', p.scope);
  u.searchParams.set('state', state);
  return reply.redirect(u.toString());
}

async function uniqueHandle(ctx: Ctx, base: string) {
  let h = base.replace(/[^a-zA-Z0-9_-]/g, '').replace(/^-+|-+$/g, '').slice(0, 24);
  if (h.length < 3) h = `user${h}`;
  for (let i = 0; i < 20; i++) {
    const cand = i === 0 ? h : `${h}${Math.floor(Math.random() * 10_000)}`;
    const ex = await ctx.db.selectFrom('users').select('id').where('handle', '=', cand).executeTakeFirst();
    if (!ex) return cand;
  }
  return `user${randomToken(6).replace(/[^a-zA-Z0-9]/g, '')}`;
}

export async function oauthCallback(ctx: Ctx, req: FastifyRequest, reply: FastifyReply) {
  const p = getProvider(ctx, req);
  const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(req.query);
  let saved: { state: string; redirect: string; p: string } | null = null;
  try {
    saved = JSON.parse(req.cookies[STATE_COOKIE] ?? 'null');
  } catch {
    /* ignore */
  }
  reply.clearCookie(STATE_COOKIE, { path: '/api/auth/oauth' });
  const fail = (code: string) => reply.redirect(`${ctx.cfg.PUBLIC_URL}/login?oauth_error=${code}`);
  if (q.error) return fail('denied');
  if (!saved || saved.p !== p.id || !q.state || saved.state !== q.state || !q.code) return fail('bad_state');

  const tokenRes = await ctx.fetch(p.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: p.clientId,
      client_secret: p.clientSecret,
      code: q.code,
      redirect_uri: callbackUrl(ctx, p.id),
      grant_type: 'authorization_code',
    }),
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
  if (!tok.access_token) return fail('token_exchange');
  const prof = await p.profile(ctx, tok.access_token);

  let userId: string | undefined = (
    await ctx.db
      .selectFrom('oauth_accounts')
      .select('user_id')
      .where('provider', '=', p.id)
      .where('provider_user_id', '=', prof.id)
      .executeTakeFirst()
  )?.user_id;

  if (!userId) {
    // link to an existing account only when the provider vouches for the email
    if (prof.email && prof.emailVerified) {
      const existing = await ctx.db
        .selectFrom('users')
        .select(['id', 'email_verified_at'])
        .where('email', '=', prof.email.toLowerCase())
        .executeTakeFirst();
      userId = existing?.id;
      if (existing && !existing.email_verified_at) {
        // Pre-account-takeover guard: whoever registered this unverified address never proved they own it.
        // The provider just did, so drop their password, sessions and pending tokens before linking.
        await ctx.db.transaction().execute(async (trx) => {
          await trx.updateTable('users').set({ password_hash: null, updated_at: new Date() }).where('id', '=', existing.id).execute();
          await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', existing.id).where('revoked_at', 'is', null).execute();
          await trx.deleteFrom('email_tokens').where('user_id', '=', existing.id).where('used_at', 'is', null).execute();
          await trx.deleteFrom('oauth_accounts').where('user_id', '=', existing.id).execute();
        });
        await markEmailVerified(ctx, existing.id);
      }
    }
    if (!userId) {
      if (!prof.email) return fail('email_required');
      const u = await ctx.db
        .insertInto('users')
        .values({
          email: prof.email.toLowerCase(),
          email_verified_at: prof.emailVerified ? new Date() : null,
          handle: await uniqueHandle(ctx, prof.login),
          display_name: prof.name.slice(0, 60),
          password_hash: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      userId = u.id;
      if (prof.emailVerified) await markEmailVerified(ctx, userId);
    }
    await ctx.db.insertInto('oauth_accounts').values({ provider: p.id, provider_user_id: prof.id, user_id: userId }).execute();
  }
  const st = await ctx.db.selectFrom('users').select('status').where('id', '=', userId).executeTakeFirstOrThrow();
  if (st.status !== 'active') return fail('suspended');
  await startSession(ctx, req, reply, userId);
  // The web app then calls POST /api/auth/refresh to obtain an access token.
  return reply.redirect(`${ctx.cfg.PUBLIC_URL}${saved.redirect}`);
}
