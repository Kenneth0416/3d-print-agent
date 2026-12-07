import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { requireUser } from '../context.js';
import { sendVerifyEmail } from '../lib/emailTokens.js';
import { ApiError, conflict, notFound } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { REFRESH_COOKIE } from '../lib/sessions.js';
import { serializeMe } from '../lib/serialize.js';
import { emailSchema, handleSchema, parse, passwordSchema } from '../lib/validate.js';
import { gcStorage, receiveUpload } from '../lib/works.js';
import { listGallery, recountComments } from './community.js';

export const meRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  const db = ctx.db;
  const load = (id: string) => db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

  app.get('/', async (req) => serializeMe(ctx, await load(requireUser(req).sub)));

  app.patch('/', async (req) => {
    const me = requireUser(req);
    const b = parse(
      z.object({ displayName: z.string().trim().max(60), bio: z.string().max(500), handle: handleSchema }).partial(),
      req.body,
    );
    if (b.handle) {
      const ex = await db.selectFrom('users').select('id').where('handle', '=', b.handle).where('id', '!=', me.sub).executeTakeFirst();
      if (ex) throw conflict('handle_taken', 'Handle already taken');
    }
    await db
      .updateTable('users')
      .set({
        ...(b.displayName !== undefined && { display_name: b.displayName }),
        ...(b.bio !== undefined && { bio: b.bio }),
        ...(b.handle !== undefined && { handle: b.handle }),
        updated_at: new Date(),
      })
      .where('id', '=', me.sub)
      .execute();
    return serializeMe(ctx, await load(me.sub));
  });

  app.post('/email', async (req) => {
    const me = requireUser(req);
    const b = parse(z.object({ email: emailSchema, password: z.string() }), req.body);
    const u = await load(me.sub);
    if (u.password_hash && !(await verifyPassword(u.password_hash, b.password))) throw new ApiError(401, 'invalid_credentials', 'Wrong password');
    const ex = await db.selectFrom('users').select('id').where('email', '=', b.email).where('id', '!=', me.sub).executeTakeFirst();
    if (ex) throw conflict('email_taken', 'Email already registered');
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ email: b.email, email_verified_at: null, updated_at: new Date() }).where('id', '=', me.sub).execute();
      // tokens issued for the previous address must not verify/reset the new one
      await trx.deleteFrom('email_tokens').where('user_id', '=', me.sub).where('used_at', 'is', null).execute();
    });
    await sendVerifyEmail(ctx, me.sub, b.email);
    return serializeMe(ctx, await load(me.sub));
  });

  app.post('/password', async (req) => {
    const me = requireUser(req);
    const b = parse(z.object({ currentPassword: z.string().optional(), newPassword: passwordSchema }), req.body);
    const u = await load(me.sub);
    // OAuth-only accounts may set a first password without the current one
    if (u.password_hash && !(await verifyPassword(u.password_hash, b.currentPassword ?? ''))) {
      throw new ApiError(401, 'invalid_credentials', 'Wrong current password');
    }
    await db.updateTable('users').set({ password_hash: await hashPassword(b.newPassword), updated_at: new Date() }).where('id', '=', me.sub).execute();
    // revoke other sessions, keep this one
    await db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', me.sub).where('id', '!=', me.sid).where('revoked_at', 'is', null).execute();
    return { ok: true };
  });

  app.put('/avatar', async (req) => {
    const me = requireUser(req);
    const f = await receiveUpload(ctx, req, { ownerId: me.sub, workId: null, versionId: null, kind: 'avatar' });
    const u = await load(me.sub);
    await db.updateTable('users').set({ avatar_file_id: f.id, updated_at: new Date() }).where('id', '=', me.sub).execute();
    if (u.avatar_file_id) {
      const old = await db.deleteFrom('files').where('id', '=', u.avatar_file_id).returning('storage_key').execute();
      await gcStorage(ctx, old.map((o) => o.storage_key));
    }
    return serializeMe(ctx, await load(me.sub));
  });

  app.delete('/avatar', async (req) => {
    const me = requireUser(req);
    const u = await load(me.sub);
    if (u.avatar_file_id) {
      await db.updateTable('users').set({ avatar_file_id: null }).where('id', '=', me.sub).execute();
      const old = await db.deleteFrom('files').where('id', '=', u.avatar_file_id).returning('storage_key').execute();
      await gcStorage(ctx, old.map((o) => o.storage_key));
    }
    return serializeMe(ctx, await load(me.sub));
  });

  app.get('/sessions', async (req) => {
    const me = requireUser(req);
    const rows = await db
      .selectFrom('sessions')
      .select(['id', 'user_agent', 'ip', 'created_at', 'last_used_at'])
      .where('user_id', '=', me.sub)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', new Date())
      .orderBy('last_used_at', 'desc')
      .execute();
    return {
      items: rows.map((s) => ({ id: s.id, userAgent: s.user_agent, ip: s.ip, createdAt: s.created_at, lastUsedAt: s.last_used_at, current: s.id === me.sid })),
    };
  });

  app.delete('/sessions/:id', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) throw notFound('Session');
    const r = await db.updateTable('sessions').set({ revoked_at: new Date() }).where('id', '=', id).where('user_id', '=', me.sub).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('Session');
    return reply.status(204).send();
  });

  app.get('/favorites', async (req) => {
    const me = requireUser(req);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(60).default(24), cursor: z.string().optional() }), req.query);
    return listGallery(ctx, req, { sort: 'favorited', favoritedBy: me.sub, limit: q.limit, cursor: q.cursor });
  });

  app.get('/likes', async (req) => {
    const me = requireUser(req);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(60).default(24), cursor: z.string().optional() }), req.query);
    return listGallery(ctx, req, { sort: 'new', likedBy: me.sub, limit: q.limit, cursor: q.cursor });
  });

  // permanently delete the account and everything it owns
  app.delete('/', async (req, reply) => {
    const me = requireUser(req);
    const b = parse(z.object({ password: z.string().optional(), confirmHandle: z.string() }), req.body);
    const u = await load(me.sub);
    if (b.confirmHandle.toLowerCase() !== u.handle.toLowerCase()) throw new ApiError(400, 'confirm_mismatch', 'confirmHandle does not match');
    if (u.password_hash && !(await verifyPassword(u.password_hash, b.password ?? ''))) throw new ApiError(401, 'invalid_credentials', 'Wrong password');
    const keys = (await db.selectFrom('files').select('storage_key').where('owner_id', '=', me.sub).execute()).map((r) => r.storage_key);
    await db.transaction().execute(async (trx) => {
      // decrement counters on other people's works this user reacted to
      for (const [table, col] of [['likes', 'like_count'], ['favorites', 'favorite_count']] as const) {
        const ids = (await trx.selectFrom(table).select('work_id').where('user_id', '=', me.sub).execute()).map((r) => r.work_id);
        if (ids.length) await trx.updateTable('works').set((eb) => ({ [col]: eb(col, '-', 1) })).where('id', 'in', ids).execute();
      }
      const commented = (await trx.selectFrom('comments').select('work_id').where('user_id', '=', me.sub).execute()).map((r) => r.work_id);
      await trx.updateTable('users').set({ avatar_file_id: null }).where('id', '=', me.sub).execute();
      await trx.deleteFrom('users').where('id', '=', me.sub).execute();
      await recountComments(trx, commented);
    });
    await gcStorage(ctx, keys);
    reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
    return reply.status(204).send();
  });
};
