import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { requireUser } from '../context.js';
import type { DB } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { serializeFile, serializeUserPublic, serializeWork } from '../lib/serialize.js';
import { parse, uuid } from '../lib/validate.js';
import { addVersion, copyVersionFiles, isPubliclyVisible, thumbnailsFor } from '../lib/works.js';
import { decodeCursor, encodeCursor } from './works.js';

/** Open reports from distinct users that auto-hide a work/comment pending moderator review. */
export const AUTO_HIDE_REPORTS = 5;

export interface GalleryOpts {
  sort: 'new' | 'popular' | 'top' | 'favorited';
  q?: string;
  tag?: string;
  ownerId?: string;
  likedBy?: string;
  favoritedBy?: string;
  remixOf?: string;
  limit: number;
  cursor?: string;
}

export async function listGallery(ctx: Ctx, req: FastifyRequest, o: GalleryOpts) {
  const offset = decodeCursor(o.cursor);
  let qb = ctx.db
    .selectFrom('works as w')
    .innerJoin('users as u', 'u.id', 'w.owner_id')
    .selectAll('w')
    .select(['u.handle', 'u.display_name', 'u.bio', 'u.avatar_file_id'])
    .where('w.visibility', '=', 'public')
    .where('w.deleted_at', 'is', null)
    .where('w.hidden_at', 'is', null)
    .where('w.published_version_id', 'is not', null)
    .where('u.status', '=', 'active');
  if (o.ownerId) qb = qb.where('w.owner_id', '=', o.ownerId);
  if (o.remixOf) qb = qb.where('w.remixed_from_work_id', '=', o.remixOf);
  if (o.tag) qb = qb.where(sql<boolean>`${o.tag.toLowerCase()} = ANY(w.tags)`);
  if (o.q) {
    const like = `%${o.q}%`;
    qb = qb.where((eb) =>
      eb.or([eb('w.title', 'ilike', like), eb('w.description', 'ilike', like), eb(sql`array_to_string(w.tags, ' ')`, 'ilike', like), eb('u.handle', 'ilike', like)]),
    );
  }
  if (o.likedBy) qb = qb.innerJoin('likes as l', (j) => j.onRef('l.work_id', '=', 'w.id').on('l.user_id', '=', o.likedBy!));
  if (o.favoritedBy) {
    qb = qb.innerJoin('favorites as f', (j) => j.onRef('f.work_id', '=', 'w.id').on('f.user_id', '=', o.favoritedBy!)).orderBy('f.created_at', 'desc');
  }
  if (o.sort === 'popular') {
    qb = qb.orderBy(
      sql`(w.like_count + w.favorite_count + 2 * w.remix_count + 0.5 * w.comment_count + 1)
          / power(extract(epoch from (now() - w.published_at)) / 3600 + 2, 1.5)`,
      'desc',
    );
  } else if (o.sort === 'top') {
    qb = qb.orderBy('w.like_count', 'desc');
  }
  qb = qb.orderBy('w.published_at', 'desc').orderBy('w.id', 'desc');
  const rows = await qb.limit(o.limit + 1).offset(offset).execute();
  const page = rows.slice(0, o.limit);
  const thumbs = await thumbnailsFor(ctx, page.map((w) => w.published_version_id));
  const viewer = await viewerState(ctx, req.auth?.sub, page.map((w) => w.id));
  return {
    items: page.map((w) => ({
      ...publicWork(w, w.published_version_id ? thumbs.get(w.published_version_id) : null),
      author: serializeUserPublic({ id: w.owner_id, handle: w.handle, display_name: w.display_name, bio: w.bio, avatar_file_id: w.avatar_file_id }),
      viewer: viewer(w.id),
    })),
    nextCursor: rows.length > o.limit ? encodeCursor(offset + o.limit) : null,
  };
}

/** Public view of a work: hides owner-only fields. */
function publicWork(w: Parameters<typeof serializeWork>[0], thumb?: string | null) {
  const { currentVersionId: _c, hidden: _h, hiddenReason: _r, deletedAt: _d, ...rest } = serializeWork(w, thumb);
  return rest;
}

async function viewerState(ctx: Ctx, userId: string | undefined, workIds: string[]) {
  if (!userId || !workIds.length) return (_id: string) => (userId ? { liked: false, favorited: false } : null);
  const [likes, favs] = await Promise.all([
    ctx.db.selectFrom('likes').select('work_id').where('user_id', '=', userId).where('work_id', 'in', workIds).execute(),
    ctx.db.selectFrom('favorites').select('work_id').where('user_id', '=', userId).where('work_id', 'in', workIds).execute(),
  ]);
  const L = new Set(likes.map((r) => r.work_id));
  const F = new Set(favs.map((r) => r.work_id));
  return (id: string) => ({ liked: L.has(id), favorited: F.has(id) });
}

export async function recountComments(db: Kysely<DB>, workIds: string[]) {
  if (!workIds.length) return;
  await db
    .updateTable('works')
    .set({
      comment_count: sql<number>`(SELECT count(*) FROM comments c WHERE c.work_id = works.id AND c.deleted_at IS NULL AND c.hidden_at IS NULL)`,
    })
    .where('id', 'in', [...new Set(workIds)])
    .execute();
}

export const communityRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  const db = ctx.db;

  /** Loads a work that the requester may see publicly (owners and moderators see hidden ones). */
  async function visibleWork(req: FastifyRequest, id: string) {
    if (!uuid.safeParse(id).success) throw notFound('Work');
    const w = await db.selectFrom('works').selectAll().where('id', '=', id).executeTakeFirst();
    if (!w || w.deleted_at || !w.published_version_id) throw notFound('Work');
    const isOwner = req.auth?.sub === w.owner_id;
    const isMod = req.auth?.role === 'moderator' || req.auth?.role === 'admin';
    if (!isPubliclyVisible(w) && !((isOwner || isMod) && w.visibility !== 'private')) throw notFound('Work');
    return w;
  }

  app.get('/works', async (req) => {
    const q = parse(
      z.object({
        sort: z.enum(['new', 'popular', 'top']).default('popular'),
        q: z.string().trim().max(100).optional(),
        tag: z.string().trim().max(30).optional(),
        limit: z.coerce.number().int().min(1).max(60).default(24),
        cursor: z.string().optional(),
      }),
      req.query,
    );
    return listGallery(ctx, req, q);
  });

  app.get('/tags', async () => {
    const rows = await sql<{ tag: string; count: string }>`
      SELECT tag, count(*) AS count FROM works, unnest(tags) AS tag
      WHERE visibility = 'public' AND deleted_at IS NULL AND hidden_at IS NULL AND published_version_id IS NOT NULL
      GROUP BY tag ORDER BY count(*) DESC, tag LIMIT 40`.execute(db);
    return { items: rows.rows.map((r) => ({ tag: r.tag, count: Number(r.count) })) };
  });

  app.get('/works/:id', async (req) => {
    const { id } = req.params as { id: string };
    const w = await visibleWork(req, id);
    await db.updateTable('works').set((eb) => ({ view_count: eb('view_count', '+', 1) })).where('id', '=', id).execute();
    const [author, v, files] = await Promise.all([
      db.selectFrom('users').selectAll().where('id', '=', w.owner_id).executeTakeFirstOrThrow(),
      db.selectFrom('work_versions').selectAll().where('id', '=', w.published_version_id!).executeTakeFirstOrThrow(),
      db.selectFrom('files').selectAll().where('version_id', '=', w.published_version_id!).orderBy('created_at').execute(),
    ]);
    let remixedFrom = null;
    if (w.remixed_from_work_id) {
      const src = await db
        .selectFrom('works as w')
        .innerJoin('users as u', 'u.id', 'w.owner_id')
        .select(['w.id', 'w.title', 'w.visibility', 'w.deleted_at', 'w.hidden_at', 'w.published_version_id', 'u.handle'])
        .where('w.id', '=', w.remixed_from_work_id)
        .executeTakeFirst();
      if (src && src.visibility !== 'private' && !src.deleted_at && !src.hidden_at) {
        remixedFrom = { workId: src.id, title: src.title, authorHandle: src.handle };
      }
    }
    const viewer = await viewerState(ctx, req.auth?.sub, [w.id]);
    const thumb = files.find((f) => f.kind === 'thumbnail');
    return {
      ...publicWork({ ...w, view_count: w.view_count + 1 }, thumb?.id),
      remixedFrom,
      author: serializeUserPublic(author),
      publishedVersion: {
        id: v.id,
        number: v.number,
        script: v.script,
        params: v.params,
        spec: v.spec,
        message: v.message,
        createdAt: v.created_at,
        files: files.map(serializeFile),
      },
      viewer: req.auth ? { ...viewer(w.id)!, isOwner: req.auth.sub === w.owner_id } : null,
    };
  });

  app.get('/works/:id/remixes', async (req) => {
    const { id } = req.params as { id: string };
    await visibleWork(req, id);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(60).default(24), cursor: z.string().optional() }), req.query);
    return listGallery(ctx, req, { sort: 'new', remixOf: id, ...q });
  });

  // ── likes & favorites (idempotent PUT/DELETE)
  for (const [path, table, col] of [
    ['like', 'likes', 'like_count'],
    ['favorite', 'favorites', 'favorite_count'],
  ] as const) {
    app.put(`/works/:id/${path}`, async (req) => {
      const me = requireUser(req);
      const { id } = req.params as { id: string };
      await visibleWork(req, id);
      const count = await db.transaction().execute(async (trx) => {
        const ins = await trx.insertInto(table).values({ user_id: me.sub, work_id: id }).onConflict((oc) => oc.doNothing()).returning('work_id').executeTakeFirst();
        if (ins) {
          await trx.updateTable('works').set((eb) => ({ [col]: eb(col, '+', 1) })).where('id', '=', id).execute();
        }
        return (await trx.selectFrom('works').select(col).where('id', '=', id).executeTakeFirstOrThrow())[col];
      });
      return { [path === 'like' ? 'liked' : 'favorited']: true, count };
    });
    app.delete(`/works/:id/${path}`, async (req) => {
      const me = requireUser(req);
      const { id } = req.params as { id: string };
      if (!uuid.safeParse(id).success) throw notFound('Work');
      const count = await db.transaction().execute(async (trx) => {
        const del = await trx.deleteFrom(table).where('user_id', '=', me.sub).where('work_id', '=', id).executeTakeFirst();
        if (Number(del.numDeletedRows)) {
          await trx.updateTable('works').set((eb) => ({ [col]: eb(col, '-', 1) })).where('id', '=', id).execute();
        }
        return (await trx.selectFrom('works').select(col).where('id', '=', id).executeTakeFirst())?.[col] ?? 0;
      });
      return { [path === 'like' ? 'liked' : 'favorited']: false, count };
    });
  }

  // ── comments
  app.get('/works/:id/comments', async (req) => {
    const { id } = req.params as { id: string };
    await visibleWork(req, id);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().optional() }), req.query);
    const offset = decodeCursor(q.cursor);
    const isMod = req.auth?.role === 'moderator' || req.auth?.role === 'admin';
    let qb = db
      .selectFrom('comments as c')
      .innerJoin('users as u', 'u.id', 'c.user_id')
      .select(['c.id', 'c.parent_id', 'c.body', 'c.created_at', 'c.edited_at', 'c.deleted_at', 'c.hidden_at', 'c.user_id', 'u.handle', 'u.display_name', 'u.bio', 'u.avatar_file_id'])
      .where('c.work_id', '=', id);
    if (!isMod) qb = qb.where('c.hidden_at', 'is', null);
    const rows = await qb.orderBy('c.created_at').orderBy('c.id').limit(q.limit + 1).offset(offset).execute();
    return {
      items: rows.slice(0, q.limit).map((c) => ({
        id: c.id,
        parentId: c.parent_id,
        body: c.deleted_at ? '' : c.body,
        deleted: !!c.deleted_at,
        hidden: !!c.hidden_at,
        author: c.deleted_at ? null : serializeUserPublic({ id: c.user_id, handle: c.handle, display_name: c.display_name, bio: c.bio, avatar_file_id: c.avatar_file_id }),
        createdAt: c.created_at,
        editedAt: c.edited_at,
        canEdit: !c.deleted_at && req.auth?.sub === c.user_id,
      })),
      nextCursor: rows.length > q.limit ? encodeCursor(offset + q.limit) : null,
    };
  });

  app.post('/works/:id/comments', { config: ctx.cfg.RATE_LIMIT ? { rateLimit: { max: 20, timeWindow: '1 minute' } } : {} }, async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await visibleWork(req, id);
    const b = parse(z.object({ body: z.string().trim().min(1).max(2000), parentId: z.string().uuid().optional() }), req.body);
    let parentId = b.parentId ?? null;
    if (parentId) {
      const p = await db.selectFrom('comments').select(['id', 'parent_id', 'work_id']).where('id', '=', parentId).executeTakeFirst();
      if (!p || p.work_id !== id) throw badRequest('bad_parent', 'parentId is not a comment on this work');
      parentId = p.parent_id ?? p.id; // threads are one level deep
    }
    const c = await db.transaction().execute(async (trx) => {
      const c = await trx.insertInto('comments').values({ work_id: id, user_id: me.sub, parent_id: parentId, body: b.body }).returningAll().executeTakeFirstOrThrow();
      await recountComments(trx, [id]);
      return c;
    });
    const u = await db.selectFrom('users').selectAll().where('id', '=', me.sub).executeTakeFirstOrThrow();
    reply.status(201);
    return { id: c.id, parentId: c.parent_id, body: c.body, deleted: false, hidden: false, author: serializeUserPublic(u), createdAt: c.created_at, editedAt: null, canEdit: true };
  });

  app.patch('/comments/:cid', async (req) => {
    const me = requireUser(req);
    const { cid } = req.params as { cid: string };
    const b = parse(z.object({ body: z.string().trim().min(1).max(2000) }), req.body);
    if (!uuid.safeParse(cid).success) throw notFound('Comment');
    const r = await db
      .updateTable('comments')
      .set({ body: b.body, edited_at: new Date() })
      .where('id', '=', cid)
      .where('user_id', '=', me.sub)
      .where('deleted_at', 'is', null)
      .returning(['id', 'body', 'edited_at'])
      .executeTakeFirst();
    if (!r) throw notFound('Comment');
    return { id: r.id, body: r.body, editedAt: r.edited_at };
  });

  // author, the work's owner, or a moderator can delete
  app.delete('/comments/:cid', async (req, reply) => {
    const me = requireUser(req);
    const { cid } = req.params as { cid: string };
    if (!uuid.safeParse(cid).success) throw notFound('Comment');
    const c = await db
      .selectFrom('comments as c')
      .innerJoin('works as w', 'w.id', 'c.work_id')
      .select(['c.id', 'c.user_id', 'c.work_id', 'w.owner_id'])
      .where('c.id', '=', cid)
      .where('c.deleted_at', 'is', null)
      .executeTakeFirst();
    if (!c) throw notFound('Comment');
    const isMod = me.role === 'moderator' || me.role === 'admin';
    if (c.user_id !== me.sub && c.owner_id !== me.sub && !isMod) throw forbidden();
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('comments').set({ deleted_at: new Date() }).where('id', '=', cid).execute();
      await recountComments(trx, [c.work_id]);
    });
    return reply.status(204).send();
  });

  // ── remix / fork into my workspace
  app.post('/works/:id/remix', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    const src = await visibleWork(req, id);
    if (!src.allow_remix && src.owner_id !== me.sub) throw forbidden('The author does not allow remixing this work');
    const { title } = parse(z.object({ title: z.string().trim().min(1).max(120).optional() }), req.body);
    const work = await db.transaction().execute(async (trx) => {
      const v = await trx.selectFrom('work_versions').selectAll().where('id', '=', src.published_version_id!).executeTakeFirstOrThrow();
      const w = await trx
        .insertInto('works')
        .values({
          owner_id: me.sub,
          title: title ?? `${src.title} Remix`,
          description: src.description,
          tags: src.tags,
          license: src.license,
          remixed_from_work_id: src.id,
          remixed_from_version_id: v.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const nv = await addVersion(trx, w.id, me.sub, {
        script: v.script,
        params: v.params as Record<string, unknown>,
        spec: v.spec as Record<string, unknown>,
        message: `Remix 自 / remixed from "${src.title}" v${v.number}`,
      });
      await copyVersionFiles(trx, v.id, { ownerId: me.sub, workId: w.id, versionId: nv.id });
      if (src.owner_id !== me.sub) {
        await trx.updateTable('works').set((eb) => ({ remix_count: eb('remix_count', '+', 1) })).where('id', '=', src.id).execute();
      }
      return trx.selectFrom('works').selectAll().where('id', '=', w.id).executeTakeFirstOrThrow();
    });
    reply.status(201);
    return { ...serializeWork(work), canEdit: true };
  });

  // ── reports
  app.post('/reports', { config: ctx.cfg.RATE_LIMIT ? { rateLimit: { max: 10, timeWindow: '1 minute' } } : {} }, async (req, reply) => {
    const me = requireUser(req);
    const b = parse(
      z.object({
        targetType: z.enum(['work', 'comment', 'user']),
        targetId: z.string().uuid(),
        reason: z.enum(['spam', 'inappropriate', 'copyright', 'dangerous', 'harassment', 'other']),
        details: z.string().max(2000).default(''),
      }),
      req.body,
    );
    const table = b.targetType === 'work' ? 'works' : b.targetType === 'comment' ? 'comments' : 'users';
    const exists = await db.selectFrom(table).select('id').where('id', '=', b.targetId).executeTakeFirst();
    if (!exists) throw notFound('Report target');
    const r = await db
      .insertInto('reports')
      .values({ reporter_id: me.sub, target_type: b.targetType, target_id: b.targetId, reason: b.reason, details: b.details })
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!r) throw conflict('already_reported', 'You already reported this');

    // auto-hide pending review once enough distinct users report it
    if (b.targetType !== 'user') {
      const open = await db
        .selectFrom('reports')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('target_type', '=', b.targetType)
        .where('target_id', '=', b.targetId)
        .where('status', '=', 'open')
        .executeTakeFirstOrThrow();
      if (Number(open.n) >= AUTO_HIDE_REPORTS) {
        if (b.targetType === 'work') {
          await db.updateTable('works').set({ hidden_at: new Date(), hidden_reason: 'auto: reported' }).where('id', '=', b.targetId).where('hidden_at', 'is', null).execute();
        } else {
          const c = await db.updateTable('comments').set({ hidden_at: new Date() }).where('id', '=', b.targetId).where('hidden_at', 'is', null).returning('work_id').executeTakeFirst();
          if (c) await recountComments(db, [c.work_id]);
        }
        await db.insertInto('moderation_log').values({ actor_id: null, action: `auto_hide_${b.targetType}`, target_type: b.targetType, target_id: b.targetId, note: `${open.n} reports` }).execute();
      }
    }
    reply.status(201);
    return { id: r.id };
  });
};
