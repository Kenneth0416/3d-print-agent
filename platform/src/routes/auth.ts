import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { requireUser } from '../context.js';
import { consumeEmailToken, createEmailToken, sendVerifyEmail } from '../lib/emailTokens.js';
import { ApiError, badRequest, conflict, unauthorized } from '../lib/errors.js';
import { DUMMY_HASH, hashPassword, verifyPassword } from '../lib/password.js';
import { REFRESH_COOKIE, rotateSession, startSession } from '../lib/sessions.js';
import { emailSchema, handleSchema, parse, passwordSchema } from '../lib/validate.js';
import { oauthProviders, oauthCallback, oauthStart } from './oauth.js';

const strict = (max: number, timeWindow = '1 minute') => ({ config: { rateLimit: { max, timeWindow } } });

export const authRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  const rl = <T extends object>(max: number) => (ctx.cfg.RATE_LIMIT ? strict(max) : ({} as T));
  const adminEmails = new Set(ctx.cfg.ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

  app.post('/register', rl(10), async (req, reply) => {
    const body = parse(
      z.object({ email: emailSchema, password: passwordSchema, handle: handleSchema, displayName: z.string().max(60).optional() }),
      req.body,
    );
    const taken = await ctx.db
      .selectFrom('users')
      .select(['email', 'handle'])
      .where((eb) => eb.or([eb('email', '=', body.email), eb('handle', '=', body.handle)]))
      .execute();
    if (taken.some((t) => t.email.toLowerCase() === body.email)) throw conflict('email_taken', 'Email already registered');
    if (taken.length) throw conflict('handle_taken', 'Handle already taken');
    const user = await ctx.db
      .insertInto('users')
      .values({
        email: body.email,
        handle: body.handle,
        display_name: body.displayName ?? '',
        password_hash: await hashPassword(body.password),
        role: adminEmails.has(body.email) ? 'admin' : 'user',
      })
      .returning(['id', 'email'])
      .executeTakeFirstOrThrow()
      .catch((e) => {
        if ((e as { code?: string }).code === '23505') throw conflict('handle_taken', 'Email or handle already taken');
        throw e;
      });
    await sendVerifyEmail(ctx, user.id, user.email);
    reply.status(201);
    return startSession(ctx, req, reply, user.id);
  });

  app.post('/login', rl(10), async (req, reply) => {
    const body = parse(z.object({ email: z.string().trim().min(1), password: z.string().min(1) }), req.body);
    // allow login with email or handle
    const id = body.email.toLowerCase();
    const user = await ctx.db
      .selectFrom('users')
      .select(['id', 'password_hash', 'status'])
      .where((eb) => eb.or([eb('email', '=', id), eb('handle', '=', body.email)]))
      .executeTakeFirst();
    const ok = await verifyPassword(user?.password_hash ?? DUMMY_HASH, body.password);
    if (!user || !user.password_hash || !ok) throw new ApiError(401, 'invalid_credentials', 'Wrong email or password');
    if (user.status !== 'active') throw new ApiError(403, 'account_suspended', 'Account is suspended');
    return startSession(ctx, req, reply, user.id);
  });

  app.post('/refresh', rl(60), async (req, reply) => {
    const body = parse(z.object({ refreshToken: z.string().optional() }), req.body);
    const token = body.refreshToken ?? req.cookies[REFRESH_COOKIE];
    if (!token) throw unauthorized('No refresh token');
    try {
      return await rotateSession(ctx, reply, token);
    } catch (e) {
      reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
      throw e;
    }
  });

  app.post('/logout', async (req, reply) => {
    const body = parse(z.object({ refreshToken: z.string().optional() }), req.body);
    const token = body.refreshToken ?? req.cookies[REFRESH_COOKIE];
    const sid = token?.split('.')[0] ?? req.auth?.sid;
    if (sid && /^[0-9a-f-]{36}$/.test(sid)) {
      await ctx.db.updateTable('sessions').set({ revoked_at: new Date() }).where('id', '=', sid).execute();
    }
    reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    return reply.status(204).send();
  });

  app.post('/verify-email', async (req) => {
    const { token } = parse(z.object({ token: z.string().min(10) }), req.body);
    const userId = await consumeEmailToken(ctx, token, 'verify_email');
    await ctx.db.updateTable('users').set({ email_verified_at: new Date() }).where('id', '=', userId).execute();
    return { ok: true };
  });

  app.post('/verify-email/resend', rl(3), async (req, reply) => {
    const me = requireUser(req);
    const u = await ctx.db.selectFrom('users').select(['email', 'email_verified_at']).where('id', '=', me.sub).executeTakeFirstOrThrow();
    if (u.email_verified_at) throw badRequest('already_verified', 'Email already verified');
    await sendVerifyEmail(ctx, me.sub, u.email);
    return reply.status(204).send();
  });

  app.post('/password/forgot', rl(5), async (req, reply) => {
    const { email } = parse(z.object({ email: emailSchema }), req.body);
    const u = await ctx.db.selectFrom('users').select(['id', 'status']).where('email', '=', email).executeTakeFirst();
    if (u && u.status === 'active') {
      const token = await createEmailToken(ctx, u.id, 'reset_password');
      await ctx.mailer.send({
        to: email,
        subject: '重置 forma 密码 / Reset your forma password',
        text: `打开以下链接设置新密码（1 小时内有效）/ Reset link (valid 1 hour):\n${ctx.cfg.PUBLIC_URL}/reset-password?token=${token}\n\n如果不是你本人操作，请忽略此邮件。`,
      });
    }
    return reply.status(204).send(); // never reveal whether the email exists
  });

  app.post('/password/reset', rl(10), async (req) => {
    const body = parse(z.object({ token: z.string().min(10), password: passwordSchema }), req.body);
    const userId = await consumeEmailToken(ctx, body.token, 'reset_password');
    await ctx.db
      .updateTable('users')
      .set({ password_hash: await hashPassword(body.password), email_verified_at: new Date(), updated_at: new Date() })
      .where('id', '=', userId)
      .execute();
    // sign out everywhere
    await ctx.db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    return { ok: true };
  });

  app.get('/oauth/providers', async () => ({ providers: oauthProviders(ctx).map((p) => p.id) }));
  app.get('/oauth/:provider/start', async (req, reply) => oauthStart(ctx, req, reply));
  app.get('/oauth/:provider/callback', async (req, reply) => oauthCallback(ctx, req, reply));

};
