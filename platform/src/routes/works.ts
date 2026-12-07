import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { requireUser } from '../context.js';
import { badRequest, notFound } from '../lib/errors.js';
import { serializeFile, serializeVersion, serializeVersionMeta, serializeWork } from '../lib/serialize.js';
import { parse } from '../lib/validate.js';
import {
  addVersion,
  copyVersionFiles,
  gcStorage,
  getOwnedWork,
  purgeWork,
  receiveUpload,
  tagsSchema,
  thumbnailsFor,
  versionInput,
} from '../lib/works.js';

const workMeta = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(5000),
  tags: tagsSchema,
  license: z.string().max(40),
  allowRemix: z.boolean(),
});

const listQuery = z.object({
  q: z.string().max(100).optional(),
  sort: z.enum(['updated', 'created', 'title']).default('updated'),
  visibility: z.enum(['private', 'unlisted', 'public']).optional(),
  trash: z.coerce.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().optional(),
});

export const decodeCursor = (c?: string) => {
  const n = c ? Number(Buffer.from(c, 'base64url').toString()) : 0;
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
export const encodeCursor = (n: number) => Buffer.from(String(n)).toString('base64url');

export const workRoutes = (ctx: Ctx) => async (app: FastifyInstance) => {
  const db = ctx.db;

  async function workDetail(id: string, userId: string) {
    const w = await getOwnedWork(ctx, id, userId, { includeDeleted: true });
    let current = null;
    if (w.current_version_id) {
      const v = await db.selectFrom('work_versions').selectAll().where('id', '=', w.current_version_id).executeTakeFirstOrThrow();
      const files = await db.selectFrom('files').selectAll().where('version_id', '=', v.id).orderBy('created_at').execute();
      current = serializeVersion(v, files);
    }
    const thumb = current?.files.find((f) => f.kind === 'thumbnail')?.id;
    const versionCount = await db.selectFrom('work_versions').select((eb) => eb.fn.countAll<string>().as('n')).where('work_id', '=', id).executeTakeFirstOrThrow();
    return { ...serializeWork(w, thumb), canEdit: true, versionCount: Number(versionCount.n), currentVersion: current };
  }

  // ── list my works
  app.get('/', async (req) => {
    const me = requireUser(req);
    const q = parse(listQuery, req.query);
    const offset = decodeCursor(q.cursor);
    let qb = db.selectFrom('works').selectAll().where('owner_id', '=', me.sub);
    qb = q.trash ? qb.where('deleted_at', 'is not', null) : qb.where('deleted_at', 'is', null);
    if (q.visibility) qb = qb.where('visibility', '=', q.visibility);
    if (q.q) qb = qb.where((eb) => eb.or([eb('title', 'ilike', `%${q.q}%`), eb(sql`array_to_string(tags, ' ')`, 'ilike', `%${q.q}%`)]));
    qb =
      q.sort === 'title'
        ? qb.orderBy('title').orderBy('id')
        : qb.orderBy(q.sort === 'created' ? 'created_at' : 'updated_at', 'desc').orderBy('id', 'desc');
    const rows = await qb.limit(q.limit + 1).offset(offset).execute();
    const page = rows.slice(0, q.limit);
    const thumbs = await thumbnailsFor(ctx, page.map((w) => w.current_version_id));
    return {
      items: page.map((w) => serializeWork(w, w.current_version_id ? thumbs.get(w.current_version_id) : null)),
      nextCursor: rows.length > q.limit ? encodeCursor(offset + q.limit) : null,
    };
  });

  // ── create
  app.post('/', async (req, reply) => {
    const me = requireUser(req);
    const body = parse(
      workMeta.partial().extend({ title: z.string().trim().min(1).max(120).default('未命名作品') }).merge(versionInput.partial()),
      req.body,
    );
    const id = await db.transaction().execute(async (trx) => {
      const w = await trx
        .insertInto('works')
        .values({
          owner_id: me.sub,
          title: body.title,
          description: body.description ?? '',
          tags: body.tags ?? [],
          license: body.license ?? 'CC-BY-4.0',
          allow_remix: body.allowRemix ?? true,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (body.script !== undefined) {
        await addVersion(trx, w.id, me.sub, versionInput.parse({ ...body, parentVersionId: undefined }));
      }
      return w.id;
    });
    reply.status(201);
    return workDetail(id, me.sub);
  });

  // ── import a bundle produced by GET /:id/export
  app.post('/import', async (req, reply) => {
    const me = requireUser(req);
    const b = parse(
      z.object({
        format: z.literal('forma-work@1'),
        work: z.object({ title: z.string().trim().min(1).max(120), description: z.string().max(5000).default(''), tags: tagsSchema.default([]) }),
        version: versionInput.pick({ script: true, params: true, spec: true, message: true }),
      }),
      req.body,
    );
    const id = await db.transaction().execute(async (trx) => {
      const w = await trx
        .insertInto('works')
        .values({ owner_id: me.sub, title: b.work.title, description: b.work.description, tags: b.work.tags })
        .returning('id')
        .executeTakeFirstOrThrow();
      await addVersion(trx, w.id, me.sub, { ...b.version, message: b.version.message || '导入 / imported' });
      return w.id;
    });
    reply.status(201);
    return workDetail(id, me.sub);
  });

  // ── detail (owner only — backend uses this as the "can edit" check)
  app.get('/:id', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    return workDetail(id, me.sub);
  });

  app.patch('/:id', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await getOwnedWork(ctx, id, me.sub);
    const b = parse(workMeta.partial(), req.body);
    await db
      .updateTable('works')
      .set({
        ...(b.title !== undefined && { title: b.title }),
        ...(b.description !== undefined && { description: b.description }),
        ...(b.tags !== undefined && { tags: b.tags }),
        ...(b.license !== undefined && { license: b.license }),
        ...(b.allowRemix !== undefined && { allow_remix: b.allowRemix }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return workDetail(id, me.sub);
  });

  // ── delete: to trash by default, ?permanent=true to purge
  app.delete('/:id', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    const { permanent } = parse(z.object({ permanent: z.coerce.boolean().default(false) }), req.query);
    const w = await getOwnedWork(ctx, id, me.sub, { includeDeleted: true });
    if (permanent) await purgeWork(ctx, w.id);
    else await db.updateTable('works').set({ deleted_at: new Date() }).where('id', '=', id).execute();
    return reply.status(204).send();
  });

  app.post('/:id/restore', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await getOwnedWork(ctx, id, me.sub, { includeDeleted: true });
    await db.updateTable('works').set({ deleted_at: null, updated_at: new Date() }).where('id', '=', id).execute();
    return workDetail(id, me.sub);
  });

  // ── duplicate: new private work with a copy of the current version (+ files)
  app.post('/:id/duplicate', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    const src = await getOwnedWork(ctx, id, me.sub);
    const { title } = parse(z.object({ title: z.string().trim().min(1).max(120).optional() }), req.body);
    const newId = await db.transaction().execute(async (trx) => {
      const w = await trx
        .insertInto('works')
        .values({
          owner_id: me.sub,
          title: title ?? `${src.title}（副本）`,
          description: src.description,
          tags: src.tags,
          license: src.license,
          allow_remix: src.allow_remix,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (src.current_version_id) {
        const v = await trx.selectFrom('work_versions').selectAll().where('id', '=', src.current_version_id).executeTakeFirstOrThrow();
        const nv = await addVersion(trx, w.id, me.sub, {
          script: v.script,
          params: v.params as Record<string, unknown>,
          spec: v.spec as Record<string, unknown>,
          message: `复制自 / duplicated from "${src.title}" v${v.number}`,
        });
        await copyVersionFiles(trx, v.id, { ownerId: me.sub, workId: w.id, versionId: nv.id });
      }
      return w.id;
    });
    reply.status(201);
    return workDetail(newId, me.sub);
  });

  // ── versions
  app.get('/:id/versions', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await getOwnedWork(ctx, id, me.sub, { includeDeleted: true });
    const rows = await db
      .selectFrom('work_versions')
      .select(['id', 'number', 'parent_version_id', 'message', 'agent_session_id', 'created_at'])
      .where('work_id', '=', id)
      .orderBy('number', 'desc')
      .execute();
    const thumbs = await thumbnailsFor(ctx, rows.map((r) => r.id));
    return { items: rows.map((r) => serializeVersionMeta(r, thumbs.get(r.id))) };
  });

  app.post('/:id/versions', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await getOwnedWork(ctx, id, me.sub);
    const body = parse(versionInput, req.body);
    const v = await db.transaction().execute((trx) => addVersion(trx, id, me.sub, body));
    reply.status(201);
    return serializeVersion(v, []);
  });

  async function getVersion(workId: string, vid: string) {
    if (!z.string().uuid().safeParse(vid).success) throw notFound('Version');
    const v = await db.selectFrom('work_versions').selectAll().where('id', '=', vid).where('work_id', '=', workId).executeTakeFirst();
    if (!v) throw notFound('Version');
    return v;
  }

  app.get('/:id/versions/:vid', async (req) => {
    const me = requireUser(req);
    const { id, vid } = req.params as { id: string; vid: string };
    await getOwnedWork(ctx, id, me.sub, { includeDeleted: true });
    const v = await getVersion(id, vid);
    const files = await db.selectFrom('files').selectAll().where('version_id', '=', v.id).orderBy('created_at').execute();
    return serializeVersion(v, files);
  });

  // restore = new version copying an old one (history is never rewritten)
  app.post('/:id/versions/:vid/restore', async (req, reply) => {
    const me = requireUser(req);
    const { id, vid } = req.params as { id: string; vid: string };
    await getOwnedWork(ctx, id, me.sub);
    const old = await getVersion(id, vid);
    const v = await db.transaction().execute(async (trx) => {
      const nv = await addVersion(trx, id, me.sub, {
        script: old.script,
        params: old.params as Record<string, unknown>,
        spec: old.spec as Record<string, unknown>,
        message: `恢复到 / restored v${old.number}`,
        parentVersionId: old.id,
      });
      await copyVersionFiles(trx, old.id, { ownerId: me.sub, workId: id, versionId: nv.id });
      return nv;
    });
    const files = await db.selectFrom('files').selectAll().where('version_id', '=', v.id).execute();
    reply.status(201);
    return serializeVersion(v, files);
  });

  // ── files attached to a version (thumbnail, stl, 3mf, glb …)
  app.post('/:id/versions/:vid/files', async (req, reply) => {
    const me = requireUser(req);
    const { id, vid } = req.params as { id: string; vid: string };
    await getOwnedWork(ctx, id, me.sub);
    await getVersion(id, vid);
    const f = await receiveUpload(ctx, req, { ownerId: me.sub, workId: id, versionId: vid });
    if (f.kind === 'thumbnail') {
      // keep one thumbnail per version
      const old = await db
        .deleteFrom('files')
        .where('version_id', '=', vid)
        .where('kind', '=', 'thumbnail')
        .where('id', '!=', f.id)
        .returning('storage_key')
        .execute();
      await gcStorage(ctx, old.map((o) => o.storage_key));
    }
    await db.updateTable('works').set({ updated_at: new Date() }).where('id', '=', id).execute();
    reply.status(201);
    return serializeFile(f);
  });

  app.delete('/:id/files/:fid', async (req, reply) => {
    const me = requireUser(req);
    const { id, fid } = req.params as { id: string; fid: string };
    await getOwnedWork(ctx, id, me.sub);
    if (!z.string().uuid().safeParse(fid).success) throw notFound('File');
    const del = await db.deleteFrom('files').where('id', '=', fid).where('work_id', '=', id).returning('storage_key').executeTakeFirst();
    if (!del) throw notFound('File');
    await gcStorage(ctx, [del.storage_key]);
    return reply.status(204).send();
  });

  // ── export bundle (JSON) — script + params + spec + file links
  app.get('/:id/export', async (req, reply) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    const { versionId } = parse(z.object({ versionId: z.string().uuid().optional() }), req.query);
    const w = await getOwnedWork(ctx, id, me.sub, { includeDeleted: true });
    const vid = versionId ?? w.current_version_id;
    if (!vid) throw badRequest('no_version', 'Work has no versions yet');
    const v = await getVersion(id, vid);
    const files = await db.selectFrom('files').selectAll().where('version_id', '=', v.id).execute();
    const safe = w.title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'work';
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${safe}-v${v.number}.forma.json`)}`);
    return {
      format: 'forma-work@1',
      exportedAt: new Date().toISOString(),
      work: { id: w.id, title: w.title, description: w.description, tags: w.tags, license: w.license },
      version: { id: v.id, number: v.number, script: v.script, params: v.params, spec: v.spec, message: v.message, createdAt: v.created_at },
      files: files.map(serializeFile),
    };
  });

  // ── publishing
  app.post('/:id/publish', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    const w = await getOwnedWork(ctx, id, me.sub);
    const b = parse(
      z.object({
        visibility: z.enum(['public', 'unlisted']).default('public'),
        versionId: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(5000).optional(),
        tags: tagsSchema.optional(),
        license: z.string().max(40).optional(),
        allowRemix: z.boolean().optional(),
      }),
      req.body,
    );
    const vid = b.versionId ?? w.current_version_id;
    if (!vid) throw badRequest('no_version', 'Save a version before publishing');
    await getVersion(id, vid);
    await db
      .updateTable('works')
      .set({
        visibility: b.visibility,
        published_version_id: vid,
        published_at: w.published_at ?? new Date(),
        ...(b.title !== undefined && { title: b.title }),
        ...(b.description !== undefined && { description: b.description }),
        ...(b.tags !== undefined && { tags: b.tags }),
        ...(b.license !== undefined && { license: b.license }),
        ...(b.allowRemix !== undefined && { allow_remix: b.allowRemix }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    return workDetail(id, me.sub);
  });

  app.post('/:id/unpublish', async (req) => {
    const me = requireUser(req);
    const { id } = req.params as { id: string };
    await getOwnedWork(ctx, id, me.sub);
    await db.updateTable('works').set({ visibility: 'private', updated_at: new Date() }).where('id', '=', id).execute();
    return workDetail(id, me.sub);
  });
};
