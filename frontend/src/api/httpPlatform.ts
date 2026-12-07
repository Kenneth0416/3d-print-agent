// HTTP adapter for platform/ (docs/platform-api.md). Every path lives in PLATFORM_PATHS so it can be
// reconciled with the contract in one place.
import type { PlatformApi } from './client';
import { request } from './http';
import {
  ApiError,
  type AdminReport,
  type Comment,
  type CommunityWorkDetail,
  type GalleryItem,
  type LoginResponse,
  type Me,
  type Page,
  type PlatformFile,
  type Session,
  type UserProfile,
  type Version,
  type VersionMeta,
  type Work,
  type WorkDetail,
} from './platformTypes';

const e = encodeURIComponent;

export const PLATFORM_PATHS = {
  // auth
  register: '/api/auth/register',
  login: '/api/auth/login',
  refresh: '/api/auth/refresh',
  logout: '/api/auth/logout',
  verifyEmail: '/api/auth/verify-email',
  verifyResend: '/api/auth/verify-email/resend',
  forgot: '/api/auth/password/forgot',
  reset: '/api/auth/password/reset',
  oauthProviders: '/api/auth/oauth/providers',
  oauthStart: (provider: string, redirect: string) => `/api/auth/oauth/${e(provider)}/start?redirect=${e(redirect)}`,
  // me
  me: '/api/me',
  meEmail: '/api/me/email',
  mePassword: '/api/me/password',
  meAvatar: '/api/me/avatar',
  meSessions: '/api/me/sessions',
  meSession: (id: string) => `/api/me/sessions/${e(id)}`,
  myFavorites: '/api/me/favorites',
  myLikes: '/api/me/likes',
  // users
  user: (handle: string) => `/api/users/${e(handle)}`,
  userWorks: (handle: string) => `/api/users/${e(handle)}/works`,
  // works
  works: '/api/works',
  workImport: '/api/works/import',
  work: (id: string) => `/api/works/${e(id)}`,
  workRestore: (id: string) => `/api/works/${e(id)}/restore`,
  duplicate: (id: string) => `/api/works/${e(id)}/duplicate`,
  versions: (id: string) => `/api/works/${e(id)}/versions`,
  version: (id: string, vid: string) => `/api/works/${e(id)}/versions/${e(vid)}`,
  versionRestore: (id: string, vid: string) => `/api/works/${e(id)}/versions/${e(vid)}/restore`,
  versionFiles: (id: string, vid: string) => `/api/works/${e(id)}/versions/${e(vid)}/files`,
  workFile: (id: string, fid: string) => `/api/works/${e(id)}/files/${e(fid)}`,
  workExport: (id: string) => `/api/works/${e(id)}/export`,
  publish: (id: string) => `/api/works/${e(id)}/publish`,
  unpublish: (id: string) => `/api/works/${e(id)}/unpublish`,
  // files
  file: (id: string) => `/api/files/${e(id)}`,
  // community
  community: '/api/community/works',
  communityTags: '/api/community/tags',
  communityWork: (id: string) => `/api/community/works/${e(id)}`,
  remixes: (id: string) => `/api/community/works/${e(id)}/remixes`,
  like: (id: string) => `/api/community/works/${e(id)}/like`,
  favorite: (id: string) => `/api/community/works/${e(id)}/favorite`,
  comments: (id: string) => `/api/community/works/${e(id)}/comments`,
  comment: (cid: string) => `/api/community/comments/${e(cid)}`,
  remix: (id: string) => `/api/community/works/${e(id)}/remix`,
  reports: '/api/community/reports',
  // admin
  adminReports: '/api/admin/reports',
  adminResolve: (id: string) => `/api/admin/reports/${e(id)}/resolve`,
} as const;
const P = PLATFORM_PATHS;

/** Lists are `{items, nextCursor}`; tolerate a bare array or a missing cursor. */
function asPage<T>(r: T[] | { items: T[]; nextCursor?: string | null }): Page<T> {
  return Array.isArray(r) ? { items: r, nextCursor: null } : { items: r.items ?? [], nextCursor: r.nextCursor ?? null };
}

function filenameFrom(res: Response, fallback: string) {
  const cd = res.headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) return decodeURIComponent(star[1]);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  return plain?.[1] ?? fallback;
}

/**
 * GET /api/admin/reports previews work/comment targets as raw rows (`hidden_at`, `work_id`, `owner_id`)
 * and calls the note `resolutionNote`; map them onto AdminReport.
 */
type RawAdminReport = AdminReport & { resolutionNote?: string | null };
function normalizeReport(r: RawAdminReport): AdminReport {
  const t = r.target as (Record<string, unknown> & NonNullable<AdminReport['target']>) | null;
  const target = t
    ? {
        ...t,
        hidden: typeof t.hidden === 'boolean' ? t.hidden : t.hidden_at != null,
        workId: t.workId ?? (typeof t.work_id === 'string' ? t.work_id : r.targetType === 'work' ? r.targetId : undefined),
      }
    : null;
  return { ...r, target, note: r.note ?? r.resolutionNote ?? null };
}

export const httpPlatform: PlatformApi = {
  mode: 'http',

  // ---------- auth ----------
  register: (input) => request<LoginResponse>(P.register, { body: input, auth: false }),
  login: (input) => request<LoginResponse>(P.login, { body: input, auth: false }),
  async refresh() {
    try {
      // The refresh token travels as the httpOnly `forma_rt` cookie (credentials: 'include' in request()).
      return await request<LoginResponse>(P.refresh, { body: {}, auth: false });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null;
      throw err;
    }
  },
  async logout() {
    await request<void>(P.logout, { body: {} });
  },
  async verifyEmail(token) {
    await request(P.verifyEmail, { body: { token }, auth: false });
  },
  async resendVerification() {
    await request<void>(P.verifyResend, { body: {} });
  },
  async forgotPassword(email) {
    await request<void>(P.forgot, { body: { email }, auth: false });
  },
  async resetPassword(token, password) {
    await request(P.reset, { body: { token, password }, auth: false });
  },
  oauthProviders: async () => (await request<{ providers: string[] }>(P.oauthProviders, { auth: false })).providers ?? [],
  oauthStartUrl: (provider, redirect) => P.oauthStart(provider, redirect),

  // ---------- me ----------
  me: () => request<Me>(P.me),
  updateMe: (patch) => request<Me>(P.me, { method: 'PATCH', body: patch }),
  changeEmail: (input) => request<Me>(P.meEmail, { body: input }),
  async changePassword(input) {
    await request(P.mePassword, { body: input });
  },
  uploadAvatar(file) {
    const fd = new FormData();
    fd.append('file', file, file instanceof File ? file.name : 'avatar.png');
    return request<Me>(P.meAvatar, { method: 'PUT', body: fd });
  },
  deleteAvatar: () => request<Me>(P.meAvatar, { method: 'DELETE' }),
  sessions: async () => asPage(await request<{ items: Session[] }>(P.meSessions)).items,
  async revokeSession(id) {
    await request<void>(P.meSession(id), { method: 'DELETE' });
  },
  myFavorites: async (cursor) => asPage(await request<Page<GalleryItem>>(P.myFavorites, { query: { cursor } })),
  myLikes: async (cursor) => asPage(await request<Page<GalleryItem>>(P.myLikes, { query: { cursor } })),
  async deleteAccount(input) {
    await request<void>(P.me, { method: 'DELETE', body: input });
  },

  // ---------- users ----------
  user: (handle) => request<UserProfile>(P.user(handle)),
  userWorks: async (handle, cursor) => asPage(await request<Page<GalleryItem>>(P.userWorks(handle), { query: { cursor } })),

  // ---------- works ----------
  listWorks: async (input = {}) =>
    asPage(
      await request<Page<Work>>(P.works, {
        query: { q: input.q, sort: input.sort, visibility: input.visibility, trash: input.trash ? 'true' : undefined, cursor: input.cursor },
      }),
    ),
  createWork: (input) => request<WorkDetail>(P.works, { body: input }),
  getWork: (id) => request<WorkDetail>(P.work(id)),
  updateWork: (id, patch) => request<WorkDetail>(P.work(id), { method: 'PATCH', body: patch }),
  async trashWork(id) {
    await request<void>(P.work(id), { method: 'DELETE' });
  },
  async deleteWorkPermanently(id) {
    await request<void>(P.work(id), { method: 'DELETE', query: { permanent: 'true' } });
  },
  restoreWork: (id) => request<WorkDetail>(P.workRestore(id), { body: {} }),
  duplicateWork: (id, title) => request<WorkDetail>(P.duplicate(id), { body: title ? { title } : {} }),
  listVersions: async (id) => asPage(await request<{ items: VersionMeta[] }>(P.versions(id))).items,
  getVersion: (id, vid) => request<Version>(P.version(id, vid)),
  createVersion: (id, input) => request<Version>(P.versions(id), { body: input }),
  restoreVersion: (id, vid) => request<Version>(P.versionRestore(id, vid), { body: {} }),
  uploadVersionFile(id, vid, kind, file, filename) {
    const fd = new FormData();
    // `kind` before `file`: multipart parsers that stream the file need the fields first.
    fd.append('kind', kind);
    fd.append('file', file, filename);
    return request<PlatformFile>(P.versionFiles(id, vid), { body: fd });
  },
  async exportWork(id, versionId) {
    const res = await request<Response>(P.workExport(id), { query: { versionId }, raw: true });
    return { blob: await res.blob(), filename: filenameFrom(res, `${id}.forma.json`) };
  },
  importWork: (bundle) => request<WorkDetail>(P.workImport, { body: bundle }),
  publishWork: (id, input) => request<WorkDetail>(P.publish(id), { body: input }),
  unpublishWork: (id) => request<WorkDetail>(P.unpublish(id), { body: {} }),

  // ---------- community ----------
  listCommunity: async (input) =>
    asPage(await request<Page<GalleryItem>>(P.community, { query: { sort: input.sort, q: input.q, tag: input.tag, cursor: input.cursor } })),
  communityTags: async () => asPage(await request<{ items: Array<{ tag: string; count: number }> }>(P.communityTags, { auth: true })).items,
  getCommunityWork: (id) => request<CommunityWorkDetail>(P.communityWork(id)),
  listRemixes: async (id, cursor) => asPage(await request<Page<GalleryItem>>(P.remixes(id), { query: { cursor } })),
  like: (id, on) => request<{ liked: boolean; count: number }>(P.like(id), { method: on ? 'PUT' : 'DELETE' }),
  favorite: (id, on) => request<{ favorited: boolean; count: number }>(P.favorite(id), { method: on ? 'PUT' : 'DELETE' }),
  listComments: async (id, cursor) => asPage(await request<Page<Comment>>(P.comments(id), { query: { cursor } })),
  addComment: (id, body, parentId) => request<Comment>(P.comments(id), { body: parentId ? { body, parentId } : { body } }),
  editComment: (cid, body) => request<Comment>(P.comment(cid), { method: 'PATCH', body: { body } }),
  async deleteComment(cid) {
    await request<void>(P.comment(cid), { method: 'DELETE' });
  },
  remix: (id, title) => request<Work & { canEdit?: boolean }>(P.remix(id), { body: title ? { title } : {} }),
  report: (input) => request<{ id: string }>(P.reports, { body: input }),

  // ---------- admin ----------
  adminReports: async (input) => {
    const page = asPage(await request<Page<RawAdminReport>>(P.adminReports, { query: { status: input.status, cursor: input.cursor } }));
    return { ...page, items: page.items.map(normalizeReport) };
  },
  async resolveReport(id, input) {
    await request(P.adminResolve(id), { body: input });
  },
};
