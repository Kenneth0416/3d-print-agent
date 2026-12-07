import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { checks, DEFAULT_DIMS, layout, stats } from '../api/mock/bracket';
import { interpret, mockWorkbench } from '../api/mock/mockWorkbench';
import { buildBracket, mockGlbUrl, parseMockGlbUrl } from '../three/bracketGeometry';
import type { AgentEvent } from '../api/types';

const A1 = { id: 'a1', name: 'A1', build_volume_mm: [256, 256, 256] as [number, number, number] };

function signedVolume(g: THREE.BufferGeometry) {
  const geo = g.index ? g.toNonIndexed() : g;
  const p = geo.attributes.position;
  let v = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    v += a.dot(b.clone().cross(c)) / 6;
  }
  return v;
}

describe('bracket model', () => {
  it('lays out holes inside the plate', () => {
    const l = layout(DEFAULT_DIMS);
    expect(l.holes).toHaveLength(4);
    for (const h of l.holes) {
      expect(h.x).toBeGreaterThan(0);
      expect(h.x).toBeLessThan(DEFAULT_DIMS.L);
    }
  });

  it('passes checks for the default and flags a thin wall', () => {
    expect(checks(DEFAULT_DIMS, A1, 'pla').status).toBe('pass');
    const thin = checks({ ...DEFAULT_DIMS, T: 2 }, A1, 'pla');
    expect(thin.status).toBe('fail');
    expect(thin.issues.find((i) => i.id === 'wall')?.bbox_mm).toBeTruthy();
  });

  it('flags a part larger than the build volume', () => {
    expect(checks({ ...DEFAULT_DIMS, L: 200 }, { ...A1, build_volume_mm: [180, 180, 180] }, 'pla').issues.some((i) => i.check === 'build_volume')).toBe(true);
  });

  it('estimates grams and time', () => {
    const s = stats(DEFAULT_DIMS);
    expect(s.grams).toBeGreaterThan(5);
    expect(s.print_minutes).toBeGreaterThan(10);
    expect(s.bbox_mm).toEqual([80, 40, 45]);
  });

  it('builds outward-facing geometry for every part, ribs included', () => {
    const g = buildBracket({ ...DEFAULT_DIMS, R: 2 });
    const names = g.children.map((c) => c.name);
    expect(names).toEqual(['base', 'wall', 'rib_0', 'rib_1']);
    for (const c of g.children) expect(signedVolume((c as THREE.Mesh).geometry)).toBeGreaterThan(0);
    expect(g.userData.features).toHaveLength(4);
  });

  it('round-trips mock GLB urls', () => {
    expect(parseMockGlbUrl(mockGlbUrl(DEFAULT_DIMS))).toEqual(DEFAULT_DIMS);
  });
});

describe('interpret', () => {
  it('maps Chinese edit requests to parameters', () => {
    const r = interpret('孔改成 M5，立板高 60，加两条加强筋', DEFAULT_DIMS, new Set());
    expect(r.m).toMatchObject({ D: 5.5, H: 60, R: 2 });
  });
  it('refuses to change locked dimensions', () => {
    const r = interpret('长 120', DEFAULT_DIMS, new Set(['L']));
    expect(r.m).toBeNull();
    expect(r.blocked).toContain('底板长度');
  });
});

describe('mock workbench (docs/api.md semantics)', () => {
  const collect = (id: string) => {
    const events: AgentEvent[] = [];
    const off = mockWorkbench.subscribe(id, (e) => events.push(e));
    return { events, off };
  };
  const waitFor = async (events: AgentEvent[], type: AgentEvent['type'], n = 1) => {
    for (let i = 0; i < 400; i++) {
      if (events.filter((e) => e.type === type).length >= n) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('timeout waiting for ' + type);
  };

  it('runs a first chat turn: spec proposal, revision, check, run_end', async () => {
    const p = await mockWorkbench.createProject({ work_id: 'w_test1', printer: 'bambu-a1', material: 'pla' });
    expect(p.head.rev).toBe(0);
    const { events, off } = collect(p.id);
    await mockWorkbench.sendMessage(p.id, { text: '做一个 L 形支架 100x40，4 个 M4 孔' });
    await waitFor(events, 'run_end');
    off();
    const types = events.map((e) => e.type);
    expect(types).toContain('spec_proposal');
    expect(types).toContain('revision');
    expect(types.indexOf('run_start')).toBeLessThan(types.indexOf('run_end'));
    const head = (await mockWorkbench.getProject(p.id)).head;
    expect(head.rev).toBeGreaterThan(0);
    expect(head.stats.bbox_mm[0]).toBe(100);
  });

  it('enforces base_rev and locked dimensions on setParams', async () => {
    const p = await mockWorkbench.getProject('demo-test');
    await expect(mockWorkbench.setParams(p.id, p.head.rev - 1, { T: 6 })).rejects.toMatchObject({ status: 409 });
    await expect(mockWorkbench.setParams(p.id, p.head.rev, { L: 120 })).rejects.toMatchObject({ status: 422 });
    const r = await mockWorkbench.setParams(p.id, p.head.rev, { T: 6 });
    expect(r.parent).toBe(p.head.rev);
    expect(r.params.find((x) => x.name === 'T')?.value).toBe(6);
  });

  it('builds candidates on separate branches and can choose one', async () => {
    const p = await mockWorkbench.getProject('demo-cand');
    const { events, off } = collect(p.id);
    await mockWorkbench.candidates(p.id, 3);
    await waitFor(events, 'run_end');
    off();
    const branches = await mockWorkbench.branches(p.id);
    const cands = branches.filter((b) => b.candidate);
    expect(cands).toHaveLength(3);
    const chosen = await mockWorkbench.chooseCandidate(p.id, cands[1].head_rev);
    expect(chosen.head.candidate?.index).toBe(1);
    expect(chosen.branches.find((b) => b.active)?.id).toBe(cands[1].id);
  });

  it('records print feedback as a calibration and a new revision', async () => {
    const p = await mockWorkbench.getProject('demo-fb');
    const r = await mockWorkbench.feedback(p.id, { rev: p.head.rev, kind: 'hole_tight' });
    expect(r.ok).toBe(true);
    const after = await mockWorkbench.getProject(p.id);
    expect(after.head.rev).toBe(p.head.rev + 1);
  });
});

describe('review fixes', () => {
  it('seeds a new project from a saved script', async () => {
    const src = (await mockWorkbench.getProject('demo-seed')).head.script.replace('T = 5', 'T = 7');
    const p = await mockWorkbench.createProject({ work_id: 'w_seed', script: src });
    expect(p.head.rev).toBeGreaterThan(0);
    expect(p.head.params.find((x) => x.name === 'T')?.value).toBe(7);
  });

  it('unlocking a spec dimension unlocks its parameter on the head', async () => {
    const p = await mockWorkbench.getProject('demo-lock');
    expect(p.head.params.find((x) => x.name === 'L')?.locked).toBe(true);
    const spec = { ...p.spec, dimensions: p.spec.dimensions.map((d) => (d.id === 'len' ? { ...d, locked: false } : d)) };
    await mockWorkbench.putSpec(p.id, spec);
    expect((await mockWorkbench.getProject(p.id)).head.params.find((x) => x.name === 'L')?.locked).toBe(false);
  });
});

describe('load', () => {
  it('commits an external script as the new head', async () => {
    const p = await mockWorkbench.getProject('demo-load');
    const r = await mockWorkbench.load(p.id, { script: p.head.script.replace('H = 40', 'H = 70'), note: '载入版本 #3' });
    expect(r.parent).toBe(p.head.rev);
    expect(r.stats.bbox_mm[2]).toBe(75);
    await expect(mockWorkbench.load(p.id, { script: 'nonsense' })).rejects.toMatchObject({ status: 422 });
  });
});
