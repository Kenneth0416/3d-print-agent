import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { requireRole } from '../context.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { serializeUserPublic } from '../lib/serialize.js';
import { parse, uuid } from '../lib/validate.js';
import { recountComments } from './community.js';
import { decodeCursor, encodeCursor } from './works.js';

export const adminRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  const db = ctx.db;
  const mod = (req: Parameters<typeof requireRole>[0]) => requireRole(req, 'moderator', 'admin');
  const idParam = (p: unknown, key = 'id') => {
    const id = (p as Record<string, string>)[key]!;
    if (!uuid.safeParse(id).success) throw notFound();
    return id;
  };
  const log = (actorId: string, action: string, targetType: string, targetId: string, note = '') =>
    db.insertInto('moderation_log').values({ actor_id: actorId, action, target_type: targetType, target_id: targetId, note }).execute();

  async function setWorkHidden(actor: string, id: string, hidden: boolean, reason = '') {
    const r = await db
      .updateTable('works')
      .set(hidden ? { hidden_at: new Date(), hidden_reason: reason || 'moderation' } : { hidden_at: null, hidden_reason: null })
      .where('id', '=', id)
      .executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('Work');
    await log(actor, hidden ? 'hide_work' : 'unhide_work', 'work', id, reason);
  }
  async function setCommentHidden(actor: string, id: string, hidden: boolean, reason = '') {
    const c = await db.updateTable('comments').set({ hidden_at: hidden ? new Date() : null }).where('id', '=', id).returning('work_id').executeTakeFirst();
    if (!c) throw notFound('Comment');
    await recountComments(db, [c.work_id]);
    await log(actor, hidden ? 'hide_comment' : 'unhide_comment', 'comment', id, reason);
  }
  async function setUserStatus(actor: { sub: string; role: string }, id: string, status: 'active' | 'suspended', reason = '') {
    const target = await db.selectFrom('users').select('role').where('id', '=', id).executeTakeFirst();
    if (!target) throw notFound('User');
    if (target.role !== 'user' && actor.role !== 'admin') throw forbidden('Only admins can suspend or unsuspend staff');
    if (id === actor.sub) throw badRequest('bad_target', 'You cannot change your own status');
    const r = await db.updateTable('users').set({ status, updated_at: new Date() }).where('id', '=', id).where('status', '!=', 'deleted').executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('User');
    if (status === 'suspended') {
      await db.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', id).where('revoked_at', 'is', null).execute();
    }
    await log(actor.sub, status === 'suspended' ? 'suspend_user' : 'unsuspend_user', 'user', id, reason);
  }

  app.get('/reports', async (req) => {
    mod(req);
    const q = parse(
      z.object({
        status: z.enum(['open', 'actioned', 'dismissed']).default('open'),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        cursor: z.string().optional(),
      }),
      req.query,
    );
    const offset = decodeCursor(q.cursor);
    const rows = await db
      .selectFrom('reports as r')
      .innerJoin('users as u', 'u.id', 'r.reporter_id')
      .selectAll('r')
      .select(['u.handle as reporter_handle'])
      .where('r.status', '=', q.status)
      .orderBy('r.created_at', q.status === 'open' ? 'asc' : 'desc')
      .limit(q.limit + 1)
      .offset(offset)
      .execute();
    const page = rows.slice(0, q.limit);
    // attach a short preview of each target
    const workIds = page.filter((r) => r.target_type === 'work').map((r) => r.target_id);
    const commentIds = page.filter((r) => r.target_type === 'comment').map((r) => r.target_id);
    const userIds = page.filter((r) => r.target_type === 'user').map((r) => r.target_id);
    const [works, comments, users] = await Promise.all([
      workIds.length ? db.selectFrom('works').select(['id', 'title', 'owner_id', 'hidden_at']).where('id', 'in', workIds).execute() : [],
      commentIds.length ? db.selectFrom('comments').select(['id', 'body', 'work_id', 'user_id', 'hidden_at']).where('id', 'in', commentIds).execute() : [],
      userIds.length ? db.selectFrom('users').select(['id', 'handle', 'display_name', 'bio', 'avatar_file_id', 'status']).where('id', 'in', userIds).execute() : [],
    ]);
    const preview = (t: string, id: string): unknown => {
      if (t === 'work') return works.find((w) => w.id === id) ?? null;
      if (t === 'comment') return comments.find((c) => c.id === id) ?? null;
      const u = users.find((x) => x.id === id);
      return u ? { ...serializeUserPublic(u), status: u.status } : null;
    };
    return {
      items: page.map((r) => ({
        id: r.id,
        targetType: r.target_type,
        targetId: r.target_id,
        target: preview(r.target_type, r.target_id),
        reason: r.reason,
        details: r.details,
        status: r.status,
        reporter: { id: r.reporter_id, handle: r.reporter_handle },
        resolutionNote: r.resolution_note,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
      })),
      nextCursor: rows.length > q.limit ? encodeCursor(offset + q.limit) : null,
    };
  });

  // resolve a report, optionally acting on the target; closes all open reports on the same target
  app.post('/reports/:id/resolve', async (req) => {
    const me = mod(req);
    const id = idParam(req.params);
    const b = parse(
      z.object({
        status: z.enum(['actioned', 'dismissed']),
        action: z.enum(['none', 'hide', 'unhide', 'suspend_user']).default('none'),
        note: z.string().max(1000).default(''),
      }),
      req.body,
    );
    const r = await db.selectFrom('reports').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound('Report');
    if (b.action === 'hide' || b.action === 'unhide') {
      const hide = b.action === 'hide';
      if (r.target_type === 'work') await setWorkHidden(me.sub, r.target_id, hide, b.note);
      else if (r.target_type === 'comment') await setCommentHidden(me.sub, r.target_id, hide, b.note);
      else throw badRequest('bad_action', 'Use suspend_user for user reports');
    } else if (b.action === 'suspend_user') {
      let uid = r.target_id;
      if (r.target_type === 'work') uid = (await db.selectFrom('works').select('owner_id').where('id', '=', r.target_id).executeTakeFirstOrThrow()).owner_id;
      if (r.target_type === 'comment') uid = (await db.selectFrom('comments').select('user_id').where('id', '=', r.target_id).executeTakeFirstOrThrow()).user_id;
      await setUserStatus(me, uid, 'suspended', b.note);
    }
    // dismissing an auto-hidden target restores it
    if (b.status === 'dismissed' && r.target_type === 'work') {
      await db.updateTable('works').set({ hidden_at: null, hidden_reason: null }).where('id', '=', r.target_id).where('hidden_reason', '=', 'auto: reported').execute();
    }
    const n = await db
      .updateTable('reports')
      .set({ status: b.status, resolved_by: me.sub, resolved_at: new Date(), resolution_note: b.note })
      .where('target_type', '=', r.target_type)
      .where('target_id', '=', r.target_id)
      .where('status', '=', 'open')
      .executeTakeFirst();
    return { ok: true, resolved: Number(n.numUpdatedRows) };
  });

  const reasonBody = z.object({ reason: z.string().max(500).default('') });
  app.post('/works/:id/hide', async (req) => {
    await setWorkHidden(mod(req).sub, idParam(req.params), true, parse(reasonBody, req.body).reason);
    return { ok: true };
  });
  app.post('/works/:id/unhide', async (req) => {
    await setWorkHidden(mod(req).sub, idParam(req.params), false);
    return { ok: true };
  });
  app.post('/comments/:id/hide', async (req) => {
    await setCommentHidden(mod(req).sub, idParam(req.params), true, parse(reasonBody, req.body).reason);
    return { ok: true };
  });
  app.post('/comments/:id/unhide', async (req) => {
    await setCommentHidden(mod(req).sub, idParam(req.params), false);
    return { ok: true };
  });
  app.post('/users/:id/suspend', async (req) => {
    await setUserStatus(mod(req), idParam(req.params), 'suspended', parse(reasonBody, req.body).reason);
    return { ok: true };
  });
  app.post('/users/:id/unsuspend', async (req) => {
    await setUserStatus(mod(req), idParam(req.params), 'active');
    return { ok: true };
  });
  app.patch('/users/:id/role', async (req) => {
    const me = requireRole(req, 'admin');
    const id = idParam(req.params);
    const { role } = parse(z.object({ role: z.enum(['user', 'moderator', 'admin']) }), req.body);
    const r = await db.updateTable('users').set({ role }).where('id', '=', id).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('User');
    await log(me.sub, `set_role_${role}`, 'user', id);
    return { ok: true };
  });

  app.get('/log', async (req) => {
    mod(req);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }), req.query);
    const rows = await db.selectFrom('moderation_log').selectAll().orderBy('created_at', 'desc').limit(q.limit).execute();
    return {
      items: rows.map((r) => ({ id: r.id, actorId: r.actor_id, action: r.action, targetType: r.target_type, targetId: r.target_id, note: r.note, createdAt: r.created_at })),
    };
  });
};
