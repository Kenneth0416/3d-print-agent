// HTTP adapter for platform/ (docs/platform-api.md). Every path lives in `P` below so it can be
// reconciled with the contract in one place.
import type { PlatformApi } from './client';
import { request } from './http';
import { ApiError, type AuthResult, type Comment, type CommunityWork, type Page, type PublicUser, type User, type Work, type WorkVersion } from './platformTypes';

const e = encodeURIComponent;

export const PLATFORM_PATHS = {
  register: '/api/auth/register',
  login: '/api/auth/login',
  refresh: '/api/auth/refresh',
  logout: '/api/auth/logout',
  forgot: '/api/auth/password/forgot',
  reset: '/api/auth/password/reset',
  me: '/api/me',
  myFavorites: '/api/me/favorites',
  works: '/api/works',
  work: (id: string) => `/api/works/${e(id)}`,
  duplicate: (id: string) => `/api/works/${e(id)}/duplicate`,
  versions: (id: string) => `/api/works/${e(id)}/versions`,
  publish: (id: string) => `/api/works/${e(id)}/publish`,
  community: '/api/community/works',
  communityWork: (id: string) => `/api/community/works/${e(id)}`,
  like: (id: string) => `/api/community/works/${e(id)}/like`,
  favorite: (id: string) => `/api/community/works/${e(id)}/favorite`,
  comments: (id: string) => `/api/community/works/${e(id)}/comments`,
  remix: (id: string) => `/api/community/works/${e(id)}/remix`,
  report: (id: string) => `/api/community/works/${e(id)}/report`,
  user: (handle: string) => `/api/users/${e(handle)}`,
} as const;
const P = PLATFORM_PATHS;

/** Some endpoints may wrap the entity (`{work: …}`); accept both. */
function unwrap<T>(v: unknown, key: string): T {
  if (v && typeof v === 'object' && key in v) return (v as Record<string, T>)[key];
  return v as T;
}

export const httpPlatform: PlatformApi = {
  mode: 'http',

  register: (input) => request<AuthResult>(P.register, { body: input, auth: false }),
  login: (input) => request<AuthResult>(P.login, { body: input, auth: false }),
  async refresh() {
    try {
      return await request<AuthResult>(P.refresh, { method: 'POST', auth: false });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null;
      throw err;
    }
  },
  async logout() {
    await request<void>(P.logout, { method: 'POST' });
  },
  async forgotPassword(email) {
    await request<void>(P.forgot, { body: { email }, auth: false });
  },
  async resetPassword(token, password) {
    await request<void>(P.reset, { body: { token, password }, auth: false });
  },
  me: async () => unwrap<User>(await request(P.me), 'user'),
  updateMe: async (patch) => unwrap<User>(await request(P.me, { method: 'PATCH', body: patch }), 'user'),

  listWorks: (input = {}) => request<Page<Work>>(P.works, { query: { q: input.q, cursor: input.cursor } }),
  getWork: async (id) => unwrap<Work>(await request(P.work(id)), 'work'),
  createWork: async (input) => unwrap<Work>(await request(P.works, { body: input }), 'work'),
  updateWork: async (id, patch) => unwrap<Work>(await request(P.work(id), { method: 'PATCH', body: patch }), 'work'),
  async deleteWork(id) {
    await request<void>(P.work(id), { method: 'DELETE' });
  },
  duplicateWork: async (id) => unwrap<Work>(await request(P.duplicate(id), { method: 'POST' }), 'work'),
  listVersions: async (workId) => {
    const r = await request<WorkVersion[] | { items: WorkVersion[] }>(P.versions(workId));
    return Array.isArray(r) ? r : r.items;
  },
  async saveVersion(workId, input) {
    const { thumbnail, ...data } = input;
    let body: unknown = data;
    if (thumbnail) {
      const fd = new FormData();
      fd.append('data', JSON.stringify(data));
      fd.append('thumbnail', thumbnail, 'thumbnail.png');
      body = fd;
    }
    return unwrap<WorkVersion>(await request(P.versions(workId), { method: 'POST', body }), 'version');
  },
  publishWork: async (id, input) => unwrap<Work>(await request(P.publish(id), { body: input }), 'work'),

  listCommunity: (input) =>
    request<Page<CommunityWork>>(P.community, { query: { sort: input.sort, q: input.q, tag: input.tag, cursor: input.cursor } }),
  getCommunityWork: async (id) => unwrap<CommunityWork>(await request(P.communityWork(id)), 'work'),
  like: (id, on) => request<{ likes: number; likedByMe: boolean }>(P.like(id), { method: on ? 'PUT' : 'DELETE' }),
  favorite: (id, on) => request<{ favorites: number; favoritedByMe: boolean }>(P.favorite(id), { method: on ? 'PUT' : 'DELETE' }),
  listComments: (id, cursor) => request<Page<Comment>>(P.comments(id), { query: { cursor } }),
  addComment: async (id, body) => unwrap<Comment>(await request(P.comments(id), { body: { body } }), 'comment'),
  remix: async (id) => unwrap<Work>(await request(P.remix(id), { method: 'POST' }), 'work'),
  async report(id, reason) {
    await request<void>(P.report(id), { body: { reason } });
  },
  listFavorites: (cursor) => request<Page<CommunityWork>>(P.myFavorites, { query: { cursor } }),
  userProfile: (handle) => request<{ user: PublicUser & { bio?: string }; works: CommunityWork[] }>(P.user(handle)),
};
