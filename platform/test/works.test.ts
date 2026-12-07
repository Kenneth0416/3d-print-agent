import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { multipart, PNG, register, setup, type Session, type TestEnv } from './helpers.js';

let t: TestEnv;
let a: Session;
let b: Session;
beforeAll(async () => {
  t = await setup();
  a = await register(t.app, 'maker');
  b = await register(t.app, 'stranger');
});
afterAll(async () => t.close());

const SCRIPT = 'w = 40  # [20..80, 1] mm: width\nbox(w, 20, 10)';

describe('works', () => {
  let id: string;

  it('creates a work with an initial version', async () => {
    const r = await t.app.inject({
      method: 'POST',
      url: '/api/works',
      headers: a.h,
      payload: { title: '手机支架', tags: ['Stand', 'phone', 'stand'], script: SCRIPT, params: { w: 50 }, spec: { requirements: [{ key: 'width', locked: true }] }, message: 'v1', agentSessionId: 'sess-1' },
    });
    expect(r.statusCode).toBe(201);
    const w = r.json();
    id = w.id;
    expect(w).toMatchObject({ title: '手机支架', tags: ['stand', 'phone'], visibility: 'private', canEdit: true, versionCount: 1 });
    expect(w.currentVersion).toMatchObject({ number: 1, script: SCRIPT, params: { w: 50 }, agentSessionId: 'sess-1' });
  });

  it('is owner-only (404 for others and anonymous)', async () => {
    expect((await t.app.inject({ url: `/api/works/${id}`, headers: b.h })).statusCode).toBe(404);
    expect((await t.app.inject({ url: `/api/works/${id}` })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/works/${id}`, headers: b.h, payload: { title: 'x' } })).statusCode).toBe(404);
    expect((await t.app.inject({ url: `/api/works/not-a-uuid`, headers: a.h })).statusCode).toBe(404);
  });

  it('appends versions, lists history, restores old version non-destructively', async () => {
    const v2 = await t.app.inject({ method: 'POST', url: `/api/works/${id}/versions`, headers: a.h, payload: { script: SCRIPT, params: { w: 60 }, message: '加宽' } });
    expect(v2.statusCode).toBe(201);
    expect(v2.json().number).toBe(2);
    const list = (await t.app.inject({ url: `/api/works/${id}/versions`, headers: a.h })).json().items;
    expect(list.map((v: { number: number }) => v.number)).toEqual([2, 1]);
    expect(list[0].parentVersionId).toBe(list[1].id);
    const restored = await t.app.inject({ method: 'POST', url: `/api/works/${id}/versions/${list[1].id}/restore`, headers: a.h });
    expect(restored.json()).toMatchObject({ number: 3, params: { w: 50 }, parentVersionId: list[1].id });
    const w = (await t.app.inject({ url: `/api/works/${id}`, headers: a.h })).json();
    expect(w.currentVersion.number).toBe(3);
  });

  it('uploads files to a version; thumbnail replaces previous one; access control on download', async () => {
    const w = (await t.app.inject({ url: `/api/works/${id}`, headers: a.h })).json();
    const vid = w.currentVersion.id;
    const up = async (kind: string, name: string, type: string, data: Buffer) => {
      const m = multipart({ kind }, { name, type, data });
      return t.app.inject({ method: 'POST', url: `/api/works/${id}/versions/${vid}/files`, headers: { ...a.h, ...m.headers }, payload: m.payload });
    };
    const t1 = await up('thumbnail', 'a.png', 'image/png', PNG);
    expect(t1.statusCode).toBe(201);
    const t2 = await up('thumbnail', 'b.png', 'image/png', PNG);
    const stl = await up('stl', '支架.stl', 'model/stl', Buffer.from('solid x\nendsolid x\n'));
    expect(stl.json()).toMatchObject({ kind: 'stl', filename: '支架.stl', size: 19 });
    expect((await up('thumbnail', 'x.txt', 'text/plain', Buffer.from('hi'))).statusCode).toBe(400);
    const noKind = multipart({}, { name: 'm.glb', type: 'model/gltf-binary', data: Buffer.from('glb') });
    const nk = await t.app.inject({ method: 'POST', url: `/api/works/${id}/versions/${vid}/files`, headers: { ...a.h, ...noKind.headers }, payload: noKind.payload });
    expect(nk.statusCode).toBe(400);
    expect(nk.json().error.code).toBe('bad_kind');
    expect((await up('exe', 'x.bin', 'application/octet-stream', Buffer.from('hi'))).statusCode).toBe(400);

    const detail = (await t.app.inject({ url: `/api/works/${id}`, headers: a.h })).json();
    expect(detail.currentVersion.files.filter((f: { kind: string }) => f.kind === 'thumbnail')).toHaveLength(1);
    expect(detail.thumbnailUrl).toBe(`/api/files/${t2.json().id}`);
    expect((await t.app.inject({ url: `/api/files/${t1.json().id}`, headers: a.h })).statusCode).toBe(404); // replaced

    const dl = await t.app.inject({ url: stl.json().url, headers: a.h });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe('solid x\nendsolid x\n');
    expect(dl.headers['content-disposition']).toContain('attachment');
    // private work: stranger cannot download
    expect((await t.app.inject({ url: stl.json().url, headers: b.h })).statusCode).toBe(404);
    expect((await t.app.inject({ url: stl.json().url })).statusCode).toBe(404);
  });

  it('lists, searches and sorts my works', async () => {
    await t.app.inject({ method: 'POST', url: '/api/works', headers: a.h, payload: { title: 'Gear' } });
    const all = (await t.app.inject({ url: '/api/works', headers: a.h })).json();
    expect(all.items).toHaveLength(2);
    expect(all.items[0].thumbnailUrl === null || typeof all.items[0].thumbnailUrl === 'string').toBe(true);
    const s = (await t.app.inject({ url: '/api/works?q=phone', headers: a.h })).json();
    expect(s.items.map((w: { title: string }) => w.title)).toEqual(['手机支架']);
    const page = (await t.app.inject({ url: '/api/works?limit=1&sort=title', headers: a.h })).json();
    expect(page.items[0].title).toBe('Gear');
    expect(page.nextCursor).toBeTruthy();
    const p2 = (await t.app.inject({ url: `/api/works?limit=1&sort=title&cursor=${page.nextCursor}`, headers: a.h })).json();
    expect(p2.items[0].title).toBe('手机支架');
    expect(p2.nextCursor).toBeNull();
    expect((await t.app.inject({ url: '/api/works', headers: b.h })).json().items).toHaveLength(0);
  });

  it('renames, duplicates (with files), trashes, restores, purges', async () => {
    const r = await t.app.inject({ method: 'PATCH', url: `/api/works/${id}`, headers: a.h, payload: { title: '支架 Pro', description: 'desc' } });
    expect(r.json().title).toBe('支架 Pro');
    const dup = (await t.app.inject({ method: 'POST', url: `/api/works/${id}/duplicate`, headers: a.h })).json();
    expect(dup.title).toBe('支架 Pro（副本）');
    expect(dup.currentVersion.files.length).toBe(2);
    expect(dup.currentVersion.params).toEqual({ w: 50 });

    expect((await t.app.inject({ method: 'DELETE', url: `/api/works/${dup.id}?permanent=false`, headers: a.h })).statusCode).toBe(204);
    expect((await t.app.inject({ url: '/api/works?trash=false', headers: a.h })).json().items.map((w: { id: string }) => w.id)).not.toContain(dup.id);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/works/${dup.id}?permanent=maybe`, headers: a.h })).statusCode).toBe(400);
    const trash = (await t.app.inject({ url: '/api/works?trash=true', headers: a.h })).json().items;
    expect(trash.map((w: { id: string }) => w.id)).toEqual([dup.id]);
    await t.app.inject({ method: 'POST', url: `/api/works/${dup.id}/restore`, headers: a.h });
    expect((await t.app.inject({ url: '/api/works?trash=true', headers: a.h })).json().items).toHaveLength(0);

    // purge the duplicate; shared storage objects must survive for the original
    expect((await t.app.inject({ method: 'DELETE', url: `/api/works/${dup.id}?permanent=true`, headers: a.h })).statusCode).toBe(204);
    expect((await t.app.inject({ url: `/api/works/${dup.id}`, headers: a.h })).statusCode).toBe(404);
    const orig = (await t.app.inject({ url: `/api/works/${id}`, headers: a.h })).json();
    const stl = orig.currentVersion.files.find((f: { kind: string }) => f.kind === 'stl');
    expect((await t.app.inject({ url: stl.url, headers: a.h })).statusCode).toBe(200);
  });

  it('exports and re-imports a bundle', async () => {
    const ex = await t.app.inject({ url: `/api/works/${id}/export`, headers: a.h });
    expect(ex.statusCode).toBe(200);
    expect(ex.headers['content-disposition']).toContain('.forma.json');
    const bundle = ex.json();
    expect(bundle).toMatchObject({ format: 'forma-work@1', version: { script: SCRIPT, params: { w: 50 } } });
    const im = await t.app.inject({ method: 'POST', url: '/api/works/import', headers: b.h, payload: bundle });
    expect(im.statusCode).toBe(201);
    expect(im.json()).toMatchObject({ title: '支架 Pro', currentVersion: { script: SCRIPT } });
  });
});
