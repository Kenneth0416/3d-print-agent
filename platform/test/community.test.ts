import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { multipart, PNG, register, setup, type Session, type TestEnv } from './helpers.js';

let t: TestEnv;
let author: Session;
let fan: Session;
let mod: Session;
let workId: string;
let v1: string;
let stlUrl: string;
let draftFileUrl: string;

beforeAll(async () => {
  t = await setup();
  author = await register(t.app, 'author');
  fan = await register(t.app, 'fan');
  mod = await register(t.app, 'modder');
  await t.ctx.db.updateTable('users').set({ role: 'moderator' }).where('id', '=', mod.user.id).execute();
  const w = (
    await t.app.inject({ method: 'POST', url: '/api/works', headers: author.h, payload: { title: 'Cable clip', tags: ['clip', 'desk'], script: 'clip()', params: { d: 6 } } })
  ).json();
  workId = w.id;
  v1 = w.currentVersion.id;
  for (const [kind, name, type, data] of [
    ['thumbnail', 't.png', 'image/png', PNG],
    ['stl', 'clip.stl', 'model/stl', Buffer.from('solid')],
  ] as const) {
    const m = multipart({ kind }, { name, type, data });
    const r = await t.app.inject({ method: 'POST', url: `/api/works/${workId}/versions/${v1}/files`, headers: { ...author.h, ...m.headers }, payload: m.payload });
    if (kind === 'stl') stlUrl = r.json().url;
  }
  // a newer, unpublished draft version with its own file
  const v2 = (await t.app.inject({ method: 'POST', url: `/api/works/${workId}/versions`, headers: author.h, payload: { script: 'clip(secret=1)' } })).json();
  const m = multipart({ kind: 'stl' }, { name: 'draft.stl', type: 'model/stl', data: Buffer.from('draft') });
  draftFileUrl = (await t.app.inject({ method: 'POST', url: `/api/works/${workId}/versions/${v2.id}/files`, headers: { ...author.h, ...m.headers }, payload: m.payload })).json().url;
});
afterAll(async () => t.close());

const inGallery = async (id: string) => (await gallery('?limit=60')).items.some((w: { id: string }) => w.id === id);
const gallery = async (qs = '', s?: Session) => (await t.app.inject({ url: `/api/community/works${qs}`, headers: s?.h })).json();

describe('community', () => {
  it('private works are not in the gallery', async () => {
    expect((await gallery()).items).toHaveLength(0);
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).statusCode).toBe(404);
  });

  it('publishes a specific version; gallery shows only that version', async () => {
    const r = await t.app.inject({ method: 'POST', url: `/api/works/${workId}/publish`, headers: author.h, payload: { versionId: v1, description: '桌面理线夹' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ visibility: 'public', publishedVersionId: v1 });
    const g = await gallery();
    expect(g.items).toHaveLength(1);
    expect(g.items[0]).toMatchObject({ title: 'Cable clip', author: { handle: 'author' }, viewer: null });
    expect(g.items[0].thumbnailUrl).toMatch(/^\/api\/files\//);
    expect(g.items[0].currentVersionId).toBeUndefined();

    const d = (await t.app.inject({ url: `/api/community/works/${workId}`, headers: fan.h })).json();
    expect(d.publishedVersion).toMatchObject({ script: 'clip()', params: { d: 6 } });
    expect(d.viewer).toEqual({ liked: false, favorited: false, isOwner: false });
    expect(d.stats.views).toBe(1);
    // published files are public, draft files are not
    expect((await t.app.inject({ url: stlUrl })).statusCode).toBe(200);
    expect((await t.app.inject({ url: draftFileUrl, headers: fan.h })).statusCode).toBe(404);
  });

  it('filters by tag and search; lists tags; user profile shows works', async () => {
    expect(await inGallery(workId)).toBe(true);
    expect((await gallery('?tag=gear')).items).toHaveLength(0);
    expect((await gallery('?q=理线')).items).toHaveLength(1);
    expect((await gallery('?sort=new')).items).toHaveLength(1);
    expect((await t.app.inject({ url: '/api/community/tags' })).json().items).toEqual(
      expect.arrayContaining([{ tag: 'clip', count: 1 }, { tag: 'desk', count: 1 }]),
    );
    expect((await t.app.inject({ url: '/api/users/author/works' })).json().items).toHaveLength(1);
    expect((await t.app.inject({ url: '/api/users/author' })).json().stats.publishedWorks).toBe(1);
  });

  it('likes and favorites are idempotent and counted', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await t.app.inject({ method: 'PUT', url: `/api/community/works/${workId}/like`, headers: fan.h });
      expect(r.json()).toEqual({ liked: true, count: 1 });
    }
    await t.app.inject({ method: 'PUT', url: `/api/community/works/${workId}/favorite`, headers: fan.h });
    expect((await gallery('', fan)).items[0].viewer).toEqual({ liked: true, favorited: true });
    expect((await t.app.inject({ url: '/api/me/favorites', headers: fan.h })).json().items).toHaveLength(1);
    expect((await t.app.inject({ url: '/api/me/likes', headers: fan.h })).json().items).toHaveLength(1);
    const un = await t.app.inject({ method: 'DELETE', url: `/api/community/works/${workId}/like`, headers: fan.h });
    expect(un.json()).toEqual({ liked: false, count: 0 });
    await t.app.inject({ method: 'DELETE', url: `/api/community/works/${workId}/like`, headers: fan.h });
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).json().stats).toMatchObject({ likes: 0, favorites: 1 });
    expect((await t.app.inject({ method: 'PUT', url: `/api/community/works/${workId}/like` })).statusCode).toBe(401);
  });

  it('comments: post, reply (flattened), edit, delete by work owner', async () => {
    const c1 = (await t.app.inject({ method: 'POST', url: `/api/community/works/${workId}/comments`, headers: fan.h, payload: { body: '很好用！' } })).json();
    const c2 = (await t.app.inject({ method: 'POST', url: `/api/community/works/${workId}/comments`, headers: author.h, payload: { body: '谢谢', parentId: c1.id } })).json();
    const c3 = (await t.app.inject({ method: 'POST', url: `/api/community/works/${workId}/comments`, headers: fan.h, payload: { body: '不客气', parentId: c2.id } })).json();
    expect(c3.parentId).toBe(c1.id);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/community/comments/${c1.id}`, headers: author.h, payload: { body: 'hack' } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/community/comments/${c1.id}`, headers: fan.h, payload: { body: '非常好用！' } })).json().body).toBe('非常好用！');
    expect((await t.app.inject({ method: 'DELETE', url: `/api/community/comments/${c3.id}`, headers: mod.h })).statusCode).toBe(204);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/community/comments/${c2.id}`, headers: fan.h })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/community/comments/${c2.id}`, headers: author.h })).statusCode).toBe(204);
    const list = (await t.app.inject({ url: `/api/community/works/${workId}/comments`, headers: fan.h })).json().items;
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ body: '非常好用！', canEdit: true, author: { handle: 'fan' } });
    expect(list[1]).toMatchObject({ deleted: true, body: '', author: null });
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).json().stats.comments).toBe(1);
  });

  it('remix copies the published version + files into my works', async () => {
    const r = await t.app.inject({ method: 'POST', url: `/api/community/works/${workId}/remix`, headers: fan.h });
    expect(r.statusCode).toBe(201);
    const mine = (await t.app.inject({ url: `/api/works/${r.json().id}`, headers: fan.h })).json();
    expect(mine).toMatchObject({ title: 'Cable clip Remix', visibility: 'private', remixedFrom: { workId, versionId: v1 } });
    expect(mine.currentVersion.script).toBe('clip()');
    expect(mine.currentVersion.files).toHaveLength(2);
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).json().stats.remixes).toBe(1);

    // publish remix → shows up under remixes, links back to original
    await t.app.inject({ method: 'POST', url: `/api/works/${mine.id}/publish`, headers: fan.h });
    expect((await t.app.inject({ url: `/api/community/works/${workId}/remixes` })).json().items).toHaveLength(1);
    expect((await t.app.inject({ url: `/api/community/works/${mine.id}` })).json().remixedFrom).toEqual({ workId, title: 'Cable clip', authorHandle: 'author' });

    await t.app.inject({ method: 'PATCH', url: `/api/works/${workId}`, headers: author.h, payload: { allowRemix: false } });
    expect((await t.app.inject({ method: 'POST', url: `/api/community/works/${workId}/remix`, headers: fan.h })).statusCode).toBe(403);
    await t.app.inject({ method: 'PATCH', url: `/api/works/${workId}`, headers: author.h, payload: { allowRemix: true } });
  });

  it('unlisted works are reachable by link but not listed; unpublish hides them', async () => {
    await t.app.inject({ method: 'POST', url: `/api/works/${workId}/publish`, headers: author.h, payload: { visibility: 'unlisted' } });
    expect(await inGallery(workId)).toBe(false);
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).statusCode).toBe(200);
    await t.app.inject({ method: 'POST', url: `/api/works/${workId}/unpublish`, headers: author.h });
    expect((await t.app.inject({ url: `/api/community/works/${workId}` })).statusCode).toBe(404);
    expect((await t.app.inject({ url: stlUrl })).statusCode).toBe(404);
    await t.app.inject({ method: 'POST', url: `/api/works/${workId}/publish`, headers: author.h });
  });

  it('reports, moderator review, hide and dismiss', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/community/reports', headers: fan.h, payload: { targetType: 'work', targetId: workId, reason: 'copyright', details: '抄袭' } });
    expect(r.statusCode).toBe(201);
    expect((await t.app.inject({ method: 'POST', url: '/api/community/reports', headers: fan.h, payload: { targetType: 'work', targetId: workId, reason: 'spam' } })).statusCode).toBe(409);
    expect((await t.app.inject({ url: '/api/admin/reports', headers: fan.h })).statusCode).toBe(403);
    const reports = (await t.app.inject({ url: '/api/admin/reports', headers: mod.h })).json().items;
    expect(reports[0]).toMatchObject({ targetType: 'work', reason: 'copyright', target: { title: 'Cable clip' }, reporter: { handle: 'fan' } });

    const res = await t.app.inject({ method: 'POST', url: `/api/admin/reports/${reports[0].id}/resolve`, headers: mod.h, payload: { status: 'actioned', action: 'hide', note: '版权' } });
    expect(res.json()).toEqual({ ok: true, resolved: 1 });
    expect(await inGallery(workId)).toBe(false);
    expect((await t.app.inject({ url: `/api/community/works/${workId}`, headers: fan.h })).statusCode).toBe(404);
    const own = (await t.app.inject({ url: `/api/works/${workId}`, headers: author.h })).json();
    expect(own).toMatchObject({ hidden: true, hiddenReason: '版权' });
    await t.app.inject({ method: 'POST', url: `/api/admin/works/${workId}/unhide`, headers: mod.h });
    expect(await inGallery(workId)).toBe(true);
    const log = (await t.app.inject({ url: '/api/admin/log', headers: mod.h })).json().items;
    expect(log.map((l: { action: string }) => l.action)).toEqual(['unhide_work', 'hide_work']);
  });

  it('auto-hides after enough distinct reports', async () => {
    const reporters = await Promise.all([1, 2, 3, 4, 5].map((i) => register(t.app, `rep${i}`)));
    for (const s of reporters) {
      await t.app.inject({ method: 'POST', url: '/api/community/reports', headers: s.h, payload: { targetType: 'work', targetId: workId, reason: 'spam' } });
    }
    expect(await inGallery(workId)).toBe(false);
    const open = (await t.app.inject({ url: '/api/admin/reports', headers: mod.h })).json().items;
    await t.app.inject({ method: 'POST', url: `/api/admin/reports/${open[0].id}/resolve`, headers: mod.h, payload: { status: 'dismissed' } });
    expect(await inGallery(workId)).toBe(true);
    expect((await t.app.inject({ url: '/api/admin/reports', headers: mod.h })).json().items).toHaveLength(0);
  });

  it('suspending a user hides their works and blocks login', async () => {
    const r = await t.app.inject({ method: 'POST', url: `/api/admin/users/${author.user.id}/suspend`, headers: mod.h, payload: { reason: 'spam' } });
    expect(r.statusCode).toBe(200);
    expect(await inGallery(workId)).toBe(false);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'author', password: 'correct horse battery' } })).statusCode).toBe(403);
    expect((await t.app.inject({ url: '/api/me', headers: author.h })).statusCode).toBe(401);
    await t.app.inject({ method: 'POST', url: `/api/admin/users/${author.user.id}/unsuspend`, headers: mod.h });
    expect(await inGallery(workId)).toBe(true);
    // moderators cannot suspend staff, directly or via a report
    const admin = await register(t.app, 'chief');
    await t.ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', admin.user.id).execute();
    expect((await t.app.inject({ method: 'POST', url: `/api/admin/users/${admin.user.id}/suspend`, headers: mod.h })).statusCode).toBe(403);
    const rep = (await t.app.inject({ method: 'POST', url: '/api/community/reports', headers: mod.h, payload: { targetType: 'user', targetId: admin.user.id, reason: 'other' } })).json();
    expect((await t.app.inject({ method: 'POST', url: `/api/admin/reports/${rep.id}/resolve`, headers: mod.h, payload: { status: 'actioned', action: 'suspend_user' } })).statusCode).toBe(403);
    expect((await t.app.inject({ url: '/api/me', headers: admin.h })).statusCode).toBe(200);
    // only admins change roles
    expect((await t.app.inject({ method: 'PATCH', url: `/api/admin/users/${fan.user.id}/role`, headers: mod.h, payload: { role: 'admin' } })).statusCode).toBe(403);
  });

  it('popular sort ranks liked works first', async () => {
    const other = (await t.app.inject({ method: 'POST', url: '/api/works', headers: fan.h, payload: { title: 'Hook', script: 'hook()' } })).json();
    await t.app.inject({ method: 'POST', url: `/api/works/${other.id}/publish`, headers: fan.h });
    await t.app.inject({ method: 'PUT', url: `/api/community/works/${workId}/like`, headers: mod.h });
    await t.app.inject({ method: 'PUT', url: `/api/community/works/${workId}/like`, headers: fan.h });
    const g = await gallery('?sort=popular');
    expect(g.items[0].id).toBe(workId);
    const n = await gallery('?sort=new');
    expect(n.items[0].id).toBe(other.id);
  });
});
