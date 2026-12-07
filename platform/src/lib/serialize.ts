import type { Selectable } from 'kysely';
import type { Ctx } from '../context.js';
import type { FilesTable, UsersTable, WorksTable, WorkVersionsTable } from '../db.js';

type User = Selectable<UsersTable>;

export const fileUrl = (id: string) => `/api/files/${id}`;
export const avatarUrl = (u: Pick<User, 'avatar_file_id'>) => (u.avatar_file_id ? fileUrl(u.avatar_file_id) : null);

export function serializeUserPublic(u: Pick<User, 'id' | 'handle' | 'display_name' | 'bio' | 'avatar_file_id'>) {
  return { id: u.id, handle: u.handle, displayName: u.display_name || u.handle, bio: u.bio, avatarUrl: avatarUrl(u) };
}

export function serializeMe(_ctx: Ctx, u: User) {
  return {
    ...serializeUserPublic(u),
    email: u.email,
    emailVerified: !!u.email_verified_at,
    role: u.role,
    hasPassword: !!u.password_hash,
    createdAt: u.created_at,
  };
}


export function serializeFile(f: Selectable<FilesTable>) {
  return {
    id: f.id,
    kind: f.kind,
    filename: f.filename,
    contentType: f.content_type,
    size: Number(f.size),
    sha256: f.sha256,
    url: fileUrl(f.id),
    createdAt: f.created_at,
  };
}

export function serializeVersionMeta(v: Pick<Selectable<WorkVersionsTable>, 'id' | 'number' | 'parent_version_id' | 'message' | 'agent_session_id' | 'created_at'>, thumbnailId?: string | null) {
  return {
    id: v.id,
    number: v.number,
    parentVersionId: v.parent_version_id,
    message: v.message,
    agentSessionId: v.agent_session_id,
    thumbnailUrl: thumbnailId ? fileUrl(thumbnailId) : null,
    createdAt: v.created_at,
  };
}

export function serializeVersion(v: Selectable<WorkVersionsTable>, files: Selectable<FilesTable>[]) {
  const thumb = files.find((f) => f.kind === 'thumbnail');
  return {
    ...serializeVersionMeta(v, thumb?.id),
    script: v.script,
    params: v.params,
    spec: v.spec,
    files: files.map(serializeFile),
  };
}

export function serializeWork(w: Selectable<WorksTable>, thumbnailId?: string | null) {
  return {
    id: w.id,
    title: w.title,
    description: w.description,
    tags: w.tags,
    visibility: w.visibility,
    license: w.license,
    allowRemix: w.allow_remix,
    currentVersionId: w.current_version_id,
    publishedVersionId: w.published_version_id,
    publishedAt: w.published_at,
    remixedFrom: w.remixed_from_work_id ? { workId: w.remixed_from_work_id, versionId: w.remixed_from_version_id } : null,
    stats: {
      likes: w.like_count,
      favorites: w.favorite_count,
      comments: w.comment_count,
      remixes: w.remix_count,
      views: w.view_count,
    },
    thumbnailUrl: thumbnailId ? fileUrl(thumbnailId) : null,
    hidden: !!w.hidden_at,
    hiddenReason: w.hidden_reason,
    deletedAt: w.deleted_at,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  };
}
