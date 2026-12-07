import { mkdir, readFile, readdir, rename, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { defaultSpec } from "../spec.js";
import type { Calibration, Revision, Spec, SpecProposal } from "../types.js";

/** Persistent per-project metadata. Model state history lives in revisions/ and the pi session. */
export type ProjectMeta = {
  id: string;
  owner: string;
  title: string;
  printer: string;
  material: string;
  spec: Spec;
  proposals: SpecProposal[];
  calibration: Calibration[];
  next_rev: number;
  created_at: string;
  updated_at: string;
};

/** A stored revision has no URLs; they are derived from project id + rev. */
export type StoredRevision = Omit<Revision, "glb_url" | "thumb_url" | "branch_id"> & {
  has_thumb: boolean;
  has_glb: boolean;
  heatmap?: boolean;
};

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidProjectId(id: string): boolean {
  return ID_RE.test(id);
}

export class ProjectStore {
  private metaCache = new Map<string, ProjectMeta>();
  private locks = new Map<string, Promise<unknown>>();

  constructor(public readonly root: string) {}

  dir(id: string): string {
    if (!isValidProjectId(id)) throw new Error(`invalid project id ${id}`);
    return join(this.root, "projects", id);
  }
  sessionDir(id: string) {
    return join(this.dir(id), "session");
  }
  private revDir(id: string) {
    return join(this.dir(id), "revisions");
  }
  private rendersDir(id: string) {
    return join(this.dir(id), "renders");
  }

  /** Serialize mutations per project. */
  async withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const chained = prev.then(() => next);
    this.locks.set(id, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(id) === chained) this.locks.delete(id);
    }
  }

  async exists(id: string): Promise<boolean> {
    if (this.metaCache.has(id)) return true;
    return existsSync(join(this.dir(id), "project.json"));
  }

  async create(init: { id: string; owner: string; title?: string; printer: string; material: string; spec?: Spec }): Promise<ProjectMeta> {
    const d = this.dir(init.id);
    await mkdir(join(d, "revisions"), { recursive: true });
    await mkdir(join(d, "renders"), { recursive: true });
    await mkdir(join(d, "session"), { recursive: true });
    const now = new Date().toISOString();
    const meta: ProjectMeta = {
      id: init.id,
      owner: init.owner,
      title: init.title ?? "未命名作品",
      printer: init.printer,
      material: init.material,
      spec: init.spec ?? defaultSpec(),
      proposals: [],
      calibration: [],
      next_rev: 1,
      created_at: now,
      updated_at: now,
    };
    await this.saveMeta(meta);
    return meta;
  }

  async getMeta(id: string): Promise<ProjectMeta | undefined> {
    const c = this.metaCache.get(id);
    if (c) return c;
    try {
      const meta = JSON.parse(await readFile(join(this.dir(id), "project.json"), "utf8")) as ProjectMeta;
      this.metaCache.set(id, meta);
      return meta;
    } catch {
      return undefined;
    }
  }

  async saveMeta(meta: ProjectMeta): Promise<void> {
    meta.updated_at = new Date().toISOString();
    this.metaCache.set(meta.id, meta);
    await atomicWrite(join(this.dir(meta.id), "project.json"), JSON.stringify(meta, null, 2));
  }

  async updateMeta(id: string, fn: (m: ProjectMeta) => void | Promise<void>): Promise<ProjectMeta> {
    return this.withLock(id, async () => {
      const m = await this.getMeta(id);
      if (!m) throw new Error(`project ${id} not found`);
      await fn(m);
      await this.saveMeta(m);
      return m;
    });
  }

  /** Reserve the next revision number. */
  async allocRev(id: string): Promise<number> {
    let rev = 0;
    await this.updateMeta(id, (m) => {
      rev = m.next_rev;
      m.next_rev += 1;
    });
    return rev;
  }

  async putRevision(id: string, r: StoredRevision, files: { glb?: Buffer; thumb?: Buffer }): Promise<void> {
    const d = this.revDir(id);
    if (files.glb) await atomicWrite(join(d, `${r.rev}.glb`), files.glb);
    if (files.thumb) await atomicWrite(join(d, `${r.rev}.png`), files.thumb);
    await atomicWrite(join(d, `${r.rev}.json`), JSON.stringify(r));
  }

  async getRevision(id: string, rev: number): Promise<StoredRevision | undefined> {
    if (!Number.isInteger(rev) || rev < 0) return undefined;
    try {
      return JSON.parse(await readFile(join(this.revDir(id), `${rev}.json`), "utf8")) as StoredRevision;
    } catch {
      return undefined;
    }
  }

  async updateRevision(id: string, rev: number, fn: (r: StoredRevision) => void): Promise<StoredRevision | undefined> {
    return this.withLock(`${id}#rev`, async () => {
      const r = await this.getRevision(id, rev);
      if (!r) return undefined;
      fn(r);
      await atomicWrite(join(this.revDir(id), `${rev}.json`), JSON.stringify(r));
      return r;
    });
  }

  async listRevisions(id: string): Promise<StoredRevision[]> {
    let names: string[] = [];
    try {
      names = await readdir(this.revDir(id));
    } catch {
      return [];
    }
    const revs = names
      .filter((n) => /^\d+\.json$/.test(n))
      .map((n) => Number(n.slice(0, -5)))
      .sort((a, b) => b - a);
    const out: StoredRevision[] = [];
    for (const r of revs) {
      const x = await this.getRevision(id, r);
      if (x) out.push(x);
    }
    return out;
  }

  async revisionFile(id: string, rev: number, kind: "glb" | "png" | "heatmap"): Promise<Buffer | undefined> {
    const name = kind === "glb" ? `${rev}.glb` : kind === "png" ? `${rev}.png` : `${rev}-heatmap.png`;
    try {
      return await readFile(join(this.revDir(id), name));
    } catch {
      return undefined;
    }
  }

  async putHeatmap(id: string, rev: number, png: Buffer) {
    await atomicWrite(join(this.revDir(id), `${rev}-heatmap.png`), png);
  }

  async putRender(id: string, png: Buffer): Promise<string> {
    const key = randomUUID();
    await atomicWrite(join(this.rendersDir(id), `${key}.png`), png);
    return key;
  }

  async getRender(id: string, key: string): Promise<Buffer | undefined> {
    if (!/^[0-9a-f-]{36}$/.test(key)) return undefined;
    try {
      return await readFile(join(this.rendersDir(id), `${key}.png`));
    } catch {
      return undefined;
    }
  }

  async hasSessionFile(id: string): Promise<string | undefined> {
    try {
      const d = this.sessionDir(id);
      const files = (await readdir(d)).filter((f) => f.endsWith(".jsonl"));
      if (!files.length) return undefined;
      let best: { f: string; t: number } | undefined;
      for (const f of files) {
        const t = (await stat(join(d, f))).mtimeMs;
        if (!best || t > best.t) best = { f, t };
      }
      return best ? join(d, best.f) : undefined;
    } catch {
      return undefined;
    }
  }
}

async function atomicWrite(path: string, data: string | Buffer) {
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}
