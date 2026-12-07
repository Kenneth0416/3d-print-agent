import type { FastifyRequest } from 'fastify';
import type { Kysely, Selectable } from 'kysely';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import type { DB, FileKind, FilesTable, WorksTable } from '../db.js';
import { randomToken, sha256 } from './crypto.js';
import { badRequest, notFound } from './errors.js';

export const FILE_KINDS = ['thumbnail', 'stl', '3mf', 'step', 'glb', 'obj', 'gcode', 'other'] as const;

const ALLOWED_TYPES: Record<string, RegExp> = {
  thumbnail: /^image\/(png|jpeg|webp)$/,
  avatar: /^image\/(png|jpeg|webp)$/,
};

export const versionInput = z.object({
  script: z.string().max(1_000_000),
  params: z.record(z.string(), z.unknown()).default({}),
  spec: z.record(z.string(), z.unknown()).default({}),
  message: z.string().max(500).default(''),
  agentSessionId: z.string().max(200).optional(),
  parentVersionId: z.string().uuid().optional(),
});
export type VersionInput = z.infer<typeof versionInput>;

export const tagsSchema = z
  .array(z.string().trim().toLowerCase().min(1).max(30))
  .max(10)
  .transform((t) => [...new Set(t)]);

export async function getOwnedWork(ctx: Ctx, id: string, userId: string, opts: { includeDeleted?: boolean } = {}) {
  if (!z.string().uuid().safeParse(id).success) throw notFound('Work');
  let q = ctx.db.selectFrom('works').selectAll().where('id', '=', id).where('owner_id', '=', userId);
  if (!opts.includeDeleted) q = q.where('deleted_at', 'is', null);
  const w = await q.executeTakeFirst();
  if (!w) throw notFound('Work');
  return w;
}

/** Appends a version and makes it current. Must run inside a transaction. */
export async function addVersion(trx: Kysely<DB>, workId: string, userId: string, v: VersionInput) {
  // lock the work row so version numbers are sequential
  const w = await trx.selectFrom('works').select(['current_version_id']).where('id', '=', workId).forUpdate().executeTakeFirstOrThrow();
  const last = await trx
    .selectFrom('work_versions')
    .select((eb) => eb.fn.max('number').as('n'))
    .where('work_id', '=', workId)
    .executeTakeFirst();
  if (v.parentVersionId) {
    const p = await trx.selectFrom('work_versions').select('id').where('id', '=', v.parentVersionId).where('work_id', '=', workId).executeTakeFirst();
    if (!p) throw badRequest('bad_parent', 'parentVersionId does not belong to this work');
  }
  const row = await trx
    .insertInto('work_versions')
    .values({
      work_id: workId,
      number: (Number(last?.n) || 0) + 1,
      parent_version_id: v.parentVersionId ?? w.current_version_id,
      script: v.script,
      params: JSON.stringify(v.params),
      spec: JSON.stringify(v.spec),
      message: v.message,
      agent_session_id: v.agentSessionId ?? null,
      created_by: userId,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await trx.updateTable('works').set({ current_version_id: row.id, updated_at: new Date() }).where('id', '=', workId).execute();
  return row;
}

/** Copies file rows (sharing storage objects) from one version to another. */
export async function copyVersionFiles(trx: Kysely<DB>, fromVersionId: string, to: { ownerId: string; workId: string; versionId: string }) {
  const files = await trx.selectFrom('files').selectAll().where('version_id', '=', fromVersionId).execute();
  if (!files.length) return;
  await trx
    .insertInto('files')
    .values(
      files.map((f) => ({
        owner_id: to.ownerId,
        work_id: to.workId,
        version_id: to.versionId,
        kind: f.kind,
        filename: f.filename,
        content_type: f.content_type,
        size: Number(f.size),
        sha256: f.sha256,
        storage_key: f.storage_key,
      })),
    )
    .execute();
}

/** Thumbnail file id per version id. */
export async function thumbnailsFor(ctx: Ctx, versionIds: (string | null)[]) {
  const ids = versionIds.filter((x): x is string => !!x);
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const rows = await ctx.db
    .selectFrom('files')
    .select(['id', 'version_id'])
    .where('version_id', 'in', ids)
    .where('kind', '=', 'thumbnail')
    .orderBy('created_at', 'desc')
    .execute();
  for (const r of rows) if (r.version_id && !map.has(r.version_id)) map.set(r.version_id, r.id);
  return map;
}

/** Reads a single multipart file into memory and stores it. */
export async function receiveUpload(
  ctx: Ctx,
  req: FastifyRequest,
  meta: { ownerId: string; workId: string | null; versionId: string | null; kind?: FileKind },
) {
  const part = await req.file();
  if (!part) throw badRequest('no_file', 'multipart field "file" is required');
  const kindField = (part.fields.kind as { value?: string } | undefined)?.value;
  const kind = (meta.kind ?? kindField) as FileKind;
  // multipart fields after the file part are not visible here: a missing kind would silently become "other"
  if (!meta.kind && !(FILE_KINDS as readonly string[]).includes(kind)) {
    throw badRequest('bad_kind', `field "kind" (sent before "file") must be one of ${FILE_KINDS.join(', ')}`);
  }
  const buf = await part.toBuffer();
  if (part.file.truncated) throw badRequest('file_too_large', `max ${ctx.cfg.MAX_UPLOAD_MB} MB`);
  const contentType = part.mimetype || 'application/octet-stream';
  if (ALLOWED_TYPES[kind] && !ALLOWED_TYPES[kind].test(contentType)) throw badRequest('bad_content_type', `${kind} must be png/jpeg/webp`);
  const filename = (part.filename || `${kind}`).replace(/[\\/\0]/g, '_').slice(0, 200);
  const key = `u/${meta.ownerId}/${randomToken(16)}`;
  await ctx.storage.put(key, buf, contentType);
  return ctx.db
    .insertInto('files')
    .values({
      owner_id: meta.ownerId,
      work_id: meta.workId,
      version_id: meta.versionId,
      kind,
      filename,
      content_type: contentType,
      size: buf.length,
      sha256: sha256(buf),
      storage_key: key,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Deletes storage objects no longer referenced by any file row. Call after the rows are gone. */
export async function gcStorage(ctx: Ctx, keys: string[]) {
  const uniq = [...new Set(keys)];
  if (!uniq.length) return;
  const still = new Set(
    (await ctx.db.selectFrom('files').select('storage_key').where('storage_key', 'in', uniq).execute()).map((r) => r.storage_key),
  );
  await Promise.all(uniq.filter((k) => !still.has(k)).map((k) => ctx.storage.delete(k).catch(() => {})));
}

export async function purgeWork(ctx: Ctx, workId: string) {
  const keys = (await ctx.db.selectFrom('files').select('storage_key').where('work_id', '=', workId).execute()).map((r) => r.storage_key);
  await ctx.db.deleteFrom('works').where('id', '=', workId).execute();
  await gcStorage(ctx, keys);
}

export function isPubliclyVisible(w: Selectable<WorksTable>) {
  return (w.visibility === 'public' || w.visibility === 'unlisted') && !w.deleted_at && !w.hidden_at && !!w.published_version_id;
}

export type FileRow = Selectable<FilesTable>;
