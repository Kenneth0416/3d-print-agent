import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { notFound } from '../lib/errors.js';
import { isPubliclyVisible } from '../lib/works.js';

export const fileRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  // Owners can read all their files; anyone can read avatars and files of a work's published version.
  app.get('/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) throw notFound('File');
    const f = await ctx.db.selectFrom('files').selectAll().where('id', '=', id).executeTakeFirst();
    if (!f) throw notFound('File');
    let allowed = f.kind === 'avatar' || req.auth?.sub === f.owner_id;
    let isPublic = f.kind === 'avatar';
    if (!allowed && f.work_id) {
      const w = await ctx.db.selectFrom('works').selectAll().where('id', '=', f.work_id).executeTakeFirst();
      allowed = !!w && isPubliclyVisible(w) && w.published_version_id === f.version_id;
      isPublic = allowed;
    }
    if (!allowed) throw notFound('File');

    const inline = f.kind === 'thumbnail' || f.kind === 'avatar';
    const signed = await ctx.storage.signedUrl(f.storage_key, f.filename, { inline });
    if (signed) return reply.redirect(signed);
    const stream = await ctx.storage.get(f.storage_key).catch(() => null);
    if (!stream) throw notFound('File');
    reply
      .header('content-type', f.content_type)
      .header('content-length', String(f.size))
      .header('etag', `"${f.sha256}"`)
      .header('cache-control', isPublic ? 'public, max-age=3600' : 'private, max-age=60')
      .header('x-content-type-options', 'nosniff')
      .header(
        'content-disposition',
        `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
      );
    return reply.send(stream);
  });
};
