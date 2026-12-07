import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { notFound } from '../lib/errors.js';
import { serializeUserPublic } from '../lib/serialize.js';
import { parse } from '../lib/validate.js';
import { listGallery } from './community.js';

export const userRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  async function byHandle(handle: string) {
    const u = await ctx.db.selectFrom('users').selectAll().where('handle', '=', handle).where('status', '=', 'active').executeTakeFirst();
    if (!u) throw notFound('User');
    return u;
  }

  app.get('/:handle', async (req) => {
    const u = await byHandle((req.params as { handle: string }).handle);
    const stats = await ctx.db
      .selectFrom('works')
      .select((eb) => [eb.fn.countAll<string>().as('works'), eb.fn.coalesce(eb.fn.sum<string>('like_count'), eb.val('0')).as('likes')])
      .where('owner_id', '=', u.id)
      .where('visibility', '=', 'public')
      .where('deleted_at', 'is', null)
      .where('hidden_at', 'is', null)
      .executeTakeFirstOrThrow();
    return {
      ...serializeUserPublic(u),
      joinedAt: u.created_at,
      stats: { publishedWorks: Number(stats.works), likesReceived: Number(stats.likes) },
    };
  });

  app.get('/:handle/works', async (req) => {
    const u = await byHandle((req.params as { handle: string }).handle);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(60).default(24), cursor: z.string().optional() }), req.query);
    return listGallery(ctx, req, { sort: 'new', ownerId: u.id, limit: q.limit, cursor: q.cursor });
  });
};
