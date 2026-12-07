// In-browser stand-in for backend/ (docs/api.md). Simulates the pi agent with a rule-based
// interpreter so the whole workbench can be used without forma, an LLM or a server.
import type { WorkbenchApi } from '../client';
import { ApiError } from '../platformTypes';
import type {
  AgentEvent,
  Branch,
  ChatMessage,
  CheckReport,
  ExportFormat,
  FeedbackInput,
  Project,
  Revision,
  RevisionSummary,
  Selection,
  Spec,
  SpecProposal,
  ToolCall,
} from '../types';
import {
  checks,
  clampDims,
  DEFAULT_DIMS,
  layout,
  M_DIAMETER,
  parts,
  PARAM_META,
  PARAM_ORDER,
  script,
  stats,
  type BracketDims,
  type MockPrinter,
} from './bracket';
import { mockGlbUrl } from '../../three/bracketGeometry';

const PRINTERS: MockPrinter[] = [
  { id: 'bambu-a1', name: 'Bambu Lab A1', build_volume_mm: [256, 256, 256] },
  { id: 'bambu-x1c', name: 'Bambu Lab X1 Carbon', build_volume_mm: [256, 256, 256] },
  { id: 'prusa-mk4s', name: 'Prusa MK4S', build_volume_mm: [250, 210, 220] },
  { id: 'prusa-mini', name: 'Prusa MINI+', build_volume_mm: [180, 180, 180] },
  { id: 'ender3-v3', name: 'Creality Ender-3 V3', build_volume_mm: [220, 220, 250] },
];
const MATERIALS = [
  { id: 'pla', name: 'PLA' },
  { id: 'petg', name: 'PETG' },
  { id: 'abs', name: 'ABS' },
  { id: 'asa', name: 'ASA' },
  { id: 'tpu', name: 'TPU 95A' },
];
const DENSITY: Record<string, number> = { pla: 1.24, petg: 1.27, abs: 1.04, asa: 1.07, tpu: 1.21 };

/** Spec dimension id ↔ bracket parameter. */
const DIM_PARAM: Record<string, keyof BracketDims> = { len: 'L', wid: 'W', hgt: 'H' };

interface ProjectState {
  id: string;
  title: string;
  printer: string;
  material: string;
  spec: Spec;
  proposals: SpecProposal[];
  revisions: Revision[];
  dims: Record<number, BracketDims>;
  branches: Branch[];
  messages: Record<string, ChatMessage[]>;
  running: boolean;
  holeComp: number;
  lockedParams: string[];
}

const STORE_KEY = 'forma.mock.workbench.v1';
const now = () => new Date().toISOString();
const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function emptySpec(): Spec {
  return { version: 1, purpose: '', dimensions: [], mating: [], loads: '', constraints: { fit_build_volume: true, watertight: true, min_wall_mm: 3 }, notes: '' };
}

function bracketSpec(m: BracketDims, purpose: string): Spec {
  return {
    version: 1,
    purpose,
    dimensions: [
      { id: 'len', label: '底板长度', target_mm: m.L, tol_mm: 0.3, locked: true, measure: { kind: 'size', axis: 'x' } },
      { id: 'wid', label: '底板宽度', target_mm: m.W, tol_mm: 0.3, locked: false, measure: { kind: 'size', axis: 'y' } },
      { id: 'hgt', label: '立板高度', target_mm: m.H, tol_mm: 0.5, locked: false, measure: { kind: 'size', part: 'wall', axis: 'z' } },
    ],
    mating: [{ id: 'screw', label: `M${Object.entries(M_DIAMETER).find(([, d]) => d === m.D)?.[0] ?? 4} 螺丝 × ${m.N}`, description: '通孔，木螺丝固定在墙上' }],
    loads: '单个支架承重约 3 kg（仅供 AI 参考，未经计算）',
    constraints: { fit_build_volume: true, watertight: true, min_wall_mm: 3 },
    notes: '',
  };
}

class MockWorkbench implements WorkbenchApi {
  readonly mode = 'mock' as const;
  private projects = new Map<string, ProjectState>();
  private listeners = new Map<string, Set<(e: AgentEvent) => void>>();
  private aborts = new Map<string, boolean>();

  constructor() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) for (const p of JSON.parse(raw) as ProjectState[]) this.projects.set(p.id, { ...p, running: false });
    } catch {
      /* ignore */
    }
  }

  private persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify([...this.projects.values()]));
    } catch {
      /* quota: ignore */
    }
  }

  private emit(id: string, e: AgentEvent) {
    this.listeners.get(id)?.forEach((fn) => fn(e));
  }

  private get(id: string): ProjectState {
    const p = this.projects.get(id);
    if (!p) throw new ApiError(404, 'not_found', '项目不存在');
    return p;
  }

  private printerOf(p: ProjectState): MockPrinter {
    return PRINTERS.find((x) => x.id === p.printer) ?? PRINTERS[0];
  }

  private activeBranch(p: ProjectState): Branch {
    return p.branches.find((b) => b.active) ?? p.branches[0];
  }

  private head(p: ProjectState): Revision {
    const b = this.activeBranch(p);
    return p.revisions.find((r) => r.rev === b.head_rev)!;
  }

  private snapshot(p: ProjectState): Project {
    return {
      id: p.id,
      title: p.title,
      printer: p.printer,
      material: p.material,
      spec: structuredClone(p.spec),
      proposals: structuredClone(p.proposals),
      head: structuredClone(this.head(p)),
      branches: structuredClone(p.branches),
      running: p.running,
    };
  }

  private lockedParams(p: ProjectState): Set<string> {
    const s = new Set<string>();
    for (const d of p.spec.dimensions) if (d.locked && DIM_PARAM[d.id]) s.add(DIM_PARAM[d.id]);
    for (const n of p.lockedParams) s.add(n);
    return s;
  }

  /** Builds a revision from dims. rev 0 is the empty model. */
  private makeRevision(p: ProjectState, m: BracketDims | null, opts: { parent: number | null; branch: string; source: Revision['source']; note: string; candidate?: Revision['candidate'] }): Revision {
    const rev = p.revisions.length ? Math.max(...p.revisions.map((r) => r.rev)) + 1 : 0;
    const printer = this.printerOf(p);
    if (!m) {
      return {
        rev, parent: opts.parent, branch_id: opts.branch, source: opts.source, note: opts.note, created_at: now(),
        script: '// 空白模型：在左侧描述你要做的零件', overrides: {}, params: [], parts: [],
        stats: { bbox_mm: [0, 0, 0], volume_mm3: 0, grams: 0, print_minutes: 0 }, acceptance: [],
        check: { status: 'pending', printer: printer.id, material: p.material, issues: [] }, glb_url: '',
      };
    }
    const locked = this.lockedParams(p);
    const sizes: Record<'x' | 'y' | 'z', number> = { x: m.L, y: m.W, z: m.H };
    const acceptance = p.spec.dimensions.map((d) => {
      const measured = sizes[d.measure.axis];
      return { id: d.id, label: d.label, locked: d.locked, pass: Math.abs(measured - d.target_mm) <= d.tol_mm, measured, expected: `${d.target_mm} ± ${d.tol_mm} mm` };
    });
    const r: Revision = {
      rev, parent: opts.parent, branch_id: opts.branch, source: opts.source, note: opts.note, created_at: now(),
      script: script(m),
      overrides: {},
      params: PARAM_ORDER.map((k) => ({ name: k, value: m[k], default: DEFAULT_DIMS[k], ...PARAM_META[k], locked: locked.has(k) })),
      parts: parts(m),
      stats: stats(m, DENSITY[p.material] ?? 1.24),
      acceptance,
      check: checks(m, printer, p.material),
      glb_url: mockGlbUrl(m),
      candidate: opts.candidate,
    };
    p.dims[rev] = m;
    return r;
  }

  private commit(p: ProjectState, r: Revision) {
    p.revisions.push(r);
    const b = p.branches.find((x) => x.id === r.branch_id);
    if (b) b.head_rev = r.rev;
    this.persist();
    this.emit(p.id, { type: 'revision', revision: structuredClone(r) });
  }

  private seedDemo(id: string, title: string): ProjectState {
    const branch: Branch = { id: 'main', label: '主线', head_rev: 0, active: true };
    const p: ProjectState = {
      id, title, printer: 'bambu-a1', material: 'pla', spec: bracketSpec(DEFAULT_DIMS, '把 25 mm 厚木搁板固定在墙上'), proposals: [], revisions: [], dims: {},
      branches: [branch], messages: { main: [] }, running: false, holeComp: 0, lockedParams: ['D'],
    };
    p.revisions.push(this.makeRevision(p, null, { parent: null, branch: 'main', source: 'agent', note: '空白' }));
    const r1 = this.makeRevision(p, { ...DEFAULT_DIMS, T: 2.5, H: 50 }, { parent: 0, branch: 'main', source: 'agent', note: '初版 L 形支架' });
    p.revisions.push(r1);
    const r2 = this.makeRevision(p, DEFAULT_DIMS, { parent: r1.rev, branch: 'main', source: 'agent', note: '加厚到 5 mm，立板 40 mm' });
    p.revisions.push(r2);
    branch.head_rev = r2.rev;
    const t = now();
    p.messages.main = [
      { id: uid('m'), role: 'user', text: '做一个 L 形支架，把 25 mm 厚的木搁板固定在墙上。底板 80×40，4 个 M4 螺丝孔，单个承重 3 kg 左右。', created_at: t },
      {
        id: uid('m'), role: 'assistant', created_at: t, text: '已按需求卡建模：底板 80×40×2.5 mm，立板 50 mm，4 个 M4 通孔。检查发现壁厚偏薄。',
        tools: [
          { call_id: 'c1', tool: 'spec_propose', label: '起草需求卡', ok: true, summary: '底板长度 80 mm（锁定）、M4 × 4' },
          { call_id: 'c2', tool: 'model_apply', label: '生成 Forma-Pipe 代码并求值', ok: true, summary: `v${r1.rev} · 水密 ✓`, rev: r1.rev },
          { call_id: 'c3', tool: 'print_check', label: '可打印性检查', ok: false, summary: '壁厚 2.5 mm 偏薄' },
        ],
      },
      { id: uid('m'), role: 'user', text: '加厚到 5 mm，立板改成 40', created_at: t },
      {
        id: uid('m'), role: 'assistant', created_at: t, text: '已更新：厚度 5 mm、立板 40 mm。检查全部通过，底板朝下打印无需支撑。',
        tools: [
          { call_id: 'c4', tool: 'params_set', label: '设置参数 T=5, H=40', ok: true, summary: `v${r2.rev}`, rev: r2.rev },
          { call_id: 'c5', tool: 'print_check', label: '可打印性检查', ok: true, summary: '全部通过' },
        ],
      },
    ];
    this.projects.set(id, p);
    this.persist();
    return p;
  }

  // ---------------- REST ----------------

  async health() {
    return { ok: true, worker: true, model: 'mock' };
  }

  async printers() {
    return { printers: structuredClone(PRINTERS), materials: structuredClone(MATERIALS) };
  }

  async createProject(input: { work_id: string; title?: string; printer?: string; material?: string; spec?: Spec; script?: string }) {
    const existing = this.projects.get(input.work_id);
    if (existing) return this.snapshot(existing);
    if (input.work_id.startsWith('demo')) return this.snapshot(this.seedDemo(input.work_id, input.title ?? '搁板 L 形支架'));
    const p: ProjectState = {
      id: input.work_id, title: input.title ?? '未命名零件', printer: input.printer ?? 'bambu-a1', material: input.material ?? 'pla',
      spec: input.spec ?? emptySpec(), proposals: [], revisions: [], dims: {},
      branches: [{ id: 'main', label: '主线', head_rev: 0, active: true }], messages: { main: [] }, running: false, holeComp: 0, lockedParams: [],
    };
    p.revisions.push(this.makeRevision(p, null, { parent: null, branch: 'main', source: 'agent', note: '空白' }));
    // Seeded from a saved platform version: rebuild the model from the script's parameter lines.
    const dims = input.script ? dimsFromScript(input.script) : null;
    if (dims) {
      const r = this.makeRevision(p, dims, { parent: 0, branch: 'main', source: 'user', note: '从保存的版本载入' });
      p.revisions.push(r);
      p.branches[0].head_rev = r.rev;
    }
    this.projects.set(p.id, p);
    this.persist();
    return this.snapshot(p);
  }

  async getProject(id: string) {
    await sleep(80);
    if (!this.projects.has(id) && id.startsWith('demo')) this.seedDemo(id, '搁板 L 形支架');
    return this.snapshot(this.get(id));
  }

  async patchProject(id: string, patch: { title?: string; printer?: string; material?: string }) {
    const p = this.get(id);
    Object.assign(p, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    // Re-check the head with the new printer / material.
    const h = this.head(p);
    const m = p.dims[h.rev];
    if (m) {
      h.check = checks(m, this.printerOf(p), p.material);
      h.stats = stats(m, DENSITY[p.material] ?? 1.24);
      this.emit(id, { type: 'check', rev: h.rev, check: structuredClone(h.check) });
    }
    this.persist();
    return this.snapshot(p);
  }

  async messages(id: string) {
    const p = this.get(id);
    return structuredClone(p.messages[this.activeBranch(p).id] ?? []);
  }

  async revisions(id: string): Promise<RevisionSummary[]> {
    const p = this.get(id);
    return p.revisions
      .filter((r) => r.rev > 0)
      .map((r) => ({
        rev: r.rev, parent: r.parent, branch_id: r.branch_id, source: r.source, note: r.note, created_at: r.created_at, stats: r.stats,
        thumb_url: r.thumb_url, candidate: r.candidate, check_status: r.check.status, acceptance_pass: r.acceptance.every((a) => a.pass), glb_url: r.glb_url,
      }))
      .reverse();
  }

  async revision(id: string, rev: number) {
    const r = this.get(id).revisions.find((x) => x.rev === rev);
    if (!r) throw new ApiError(404, 'not_found', '版本不存在');
    return structuredClone(r);
  }

  async setParams(id: string, base_rev: number, values: Record<string, number>) {
    const p = this.get(id);
    if (p.running) throw new ApiError(409, 'busy', 'AI 正在修改模型，请稍候');
    const h = this.head(p);
    if (h.rev !== base_rev) throw new ApiError(409, 'stale', '模型已更新，请刷新后再改');
    const base = p.dims[h.rev] ?? DEFAULT_DIMS;
    const locked = this.lockedParams(p);
    const blocked = Object.keys(values).filter((k) => locked.has(k) && values[k] !== base[k as keyof BracketDims]);
    if (blocked.length) throw new ApiError(422, 'locked', `${blocked.map((k) => PARAM_META[k as keyof BracketDims]?.label ?? k).join('、')}已锁定`);
    const m = clampDims({ ...base, ...values } as BracketDims);
    const note = Object.entries(values).map(([k, v]) => `${PARAM_META[k as keyof BracketDims]?.label ?? k} ${v}`).join('，');
    const r = this.makeRevision(p, m, { parent: h.rev, branch: h.branch_id, source: 'user', note: `手动调整：${note}` });
    this.commit(p, r);
    return structuredClone(r);
  }

  async revert(id: string, rev: number) {
    const p = this.get(id);
    const src = p.revisions.find((r) => r.rev === rev);
    if (!src) throw new ApiError(404, 'not_found', '版本不存在');
    const h = this.head(p);
    const r = this.makeRevision(p, p.dims[rev] ?? null, { parent: h.rev, branch: h.branch_id, source: 'revert', note: `回到 v${rev}` });
    this.commit(p, r);
    return structuredClone(r);
  }

  async load(id: string, input: { script: string; overrides?: Record<string, number>; spec?: Spec; note?: string }) {
    const p = this.get(id);
    if (p.running) throw new ApiError(409, 'busy', 'AI 正在运行');
    const dims = dimsFromScript(input.script);
    if (!dims) throw new ApiError(422, 'eval_failed', '脚本无法求值');
    if (input.spec) {
      p.spec = { ...structuredClone(input.spec), version: p.spec.version + 1 };
      this.emit(id, { type: 'spec', spec: structuredClone(p.spec) });
    }
    const h = this.head(p);
    const r = this.makeRevision(p, { ...dims, ...(input.overrides ?? {}) } as BracketDims, { parent: h.rev, branch: h.branch_id, source: 'user', note: input.note ?? '载入版本' });
    this.commit(p, r);
    return structuredClone(r);
  }

  async check(id: string, rev?: number): Promise<CheckReport> {
    const p = this.get(id);
    const r = rev === undefined ? this.head(p) : p.revisions.find((x) => x.rev === rev)!;
    const m = p.dims[r.rev];
    if (m) r.check = checks(m, this.printerOf(p), p.material);
    this.emit(id, { type: 'check', rev: r.rev, check: structuredClone(r.check) });
    return structuredClone(r.check);
  }

  async putSpec(id: string, spec: Spec) {
    const p = this.get(id);
    if (spec.version !== p.spec.version) throw new ApiError(409, 'stale', '需求卡已被修改，请刷新');
    p.spec = { ...structuredClone(spec), version: spec.version + 1 };
    // Locks change which params are editable; refresh head params.
    const h = this.head(p);
    const locked = this.lockedParams(p);
    h.params = h.params.map((x) => ({ ...x, locked: locked.has(x.name) }));
    this.persist();
    this.emit(id, { type: 'spec', spec: structuredClone(p.spec) });
    return { spec: structuredClone(p.spec) };
  }

  async answerProposal(id: string, pid: string, accept: boolean) {
    const p = this.get(id);
    const pr = p.proposals.find((x) => x.id === pid);
    if (!pr) throw new ApiError(404, 'not_found', '提案不存在');
    pr.status = accept ? 'accepted' : 'rejected';
    if (accept) p.spec = { ...p.spec, ...structuredClone(pr.patch), version: p.spec.version + 1 };
    this.persist();
    this.emit(id, { type: 'spec', spec: structuredClone(p.spec) });
    return { spec: structuredClone(p.spec), proposal: structuredClone(pr) };
  }

  async candidates(id: string, count: number, brief?: string) {
    const group = uid('g');
    void this.run(id, { text: brief ?? '给我几个方案', candidates: Math.min(4, Math.max(2, count)), group });
    return { group };
  }

  async chooseCandidate(id: string, rev: number) {
    const p = this.get(id);
    const r = p.revisions.find((x) => x.rev === rev);
    if (!r) throw new ApiError(404, 'not_found', '版本不存在');
    return this.checkout(id, r.branch_id);
  }

  async branches(id: string) {
    return structuredClone(this.get(id).branches);
  }

  async checkout(id: string, branchId: string) {
    const p = this.get(id);
    p.branches.forEach((b) => (b.active = b.id === branchId));
    this.persist();
    this.emit(id, { type: 'branches', branches: structuredClone(p.branches) });
    this.emit(id, { type: 'revision', revision: structuredClone(this.head(p)) });
    return this.snapshot(p);
  }

  async exportFile(id: string, rev: number, format: ExportFormat) {
    const p = this.get(id);
    const m = p.dims[rev];
    if (!m) throw new ApiError(404, 'not_found', '这个版本没有几何');
    const base = `${p.title || 'forma'}-v${rev}`;
    const { exportMock } = await import('../../three/exportMock');
    const blob = await exportMock(m, format);
    return { url: URL.createObjectURL(blob), filename: `${base}.${format}` };
  }

  async feedback(id: string, input: FeedbackInput) {
    const p = this.get(id);
    const delta = input.kind === 'hole_tight' ? 0.2 : input.kind === 'hole_loose' ? -0.1 : 0;
    p.holeComp = Math.round((p.holeComp + delta) * 100) / 100;
    this.persist();
    const calibration = { printer: p.printer, hole_compensation_mm: p.holeComp, message: delta ? `已记录：这台打印机的孔径补偿 ${p.holeComp > 0 ? '+' : ''}${p.holeComp} mm，之后所有项目自动应用。` : '已记录反馈。' };
    if (delta) {
      const h = this.head(p);
      const m = p.dims[h.rev];
      if (m) {
        const r = this.makeRevision(p, { ...m, D: Math.round((m.D + delta) * 10) / 10 }, { parent: h.rev, branch: h.branch_id, source: 'agent', note: `按打印反馈调整孔径 ${delta > 0 ? '+' : ''}${delta} mm` });
        this.commit(p, r);
      }
    }
    return { ok: true, calibration };
  }

  async authedBlobUrl(url: string) {
    return url;
  }

  subscribe(id: string, onEvent: (e: AgentEvent) => void, onStatus?: (s: 'open' | 'reconnecting') => void) {
    let set = this.listeners.get(id);
    if (!set) this.listeners.set(id, (set = new Set()));
    set.add(onEvent);
    onStatus?.('open');
    queueMicrotask(() => {
      if (this.projects.has(id)) onEvent({ type: 'hello', project: this.snapshot(this.get(id)) });
    });
    return () => {
      set!.delete(onEvent);
    };
  }

  async sendMessage(id: string, input: { text: string; selection?: Selection }) {
    const p = this.get(id);
    if (p.running) throw new ApiError(409, 'busy', 'AI 正在运行');
    const run_id = uid('run');
    void this.run(id, { text: input.text, selection: input.selection, run_id });
    return { run_id };
  }

  async abort(id: string) {
    this.aborts.set(id, true);
  }

  // ---------------- simulated agent ----------------

  private async run(id: string, opts: { text: string; selection?: Selection; run_id?: string; candidates?: number; group?: string }) {
    const p = this.get(id);
    const run_id = opts.run_id ?? uid('run');
    const branch = this.activeBranch(p);
    p.running = true;
    this.aborts.set(id, false);
    const kind = opts.candidates ? 'candidates' : /^修复/.test(opts.text) ? 'fix' : 'chat';
    this.emit(id, { type: 'run_start', run_id, kind });

    const userMsg: ChatMessage = { id: uid('m'), role: 'user', text: opts.text, created_at: now() };
    (p.messages[branch.id] ??= []).push(userMsg);
    this.emit(id, { type: 'message', run_id, message: structuredClone(userMsg) });

    const message_id = uid('m');
    const tools: ToolCall[] = [];
    const aborted = () => this.aborts.get(id) === true;
    const tool = async (name: string, label: string, work: () => { ok: boolean; summary: string; rev?: number }, ms = 450) => {
      const call_id = uid('c');
      this.emit(id, { type: 'tool_start', run_id, call_id, tool: name, label });
      await sleep(ms);
      const res = work();
      tools.push({ call_id, tool: name, label, ...res });
      this.emit(id, { type: 'tool_end', run_id, call_id, tool: name, label, ...res });
      return res;
    };
    const say = async (text: string) => {
      for (const chunk of text.match(/.{1,6}/gsu) ?? []) {
        if (aborted()) return;
        this.emit(id, { type: 'text_delta', run_id, message_id, delta: chunk });
        await sleep(28);
      }
    };

    let reply = '';
    try {
      if (opts.candidates) {
        reply = await this.runCandidates(p, opts.candidates, opts.group!, tool);
      } else {
        reply = await this.runChat(p, opts.text, opts.selection, tool, run_id);
      }
      if (aborted()) reply = reply ? reply + '\n（已停止）' : '已停止。';
      await say(reply);
      const msg: ChatMessage = { id: message_id, role: 'assistant', text: reply, created_at: now(), tools };
      p.messages[branch.id].push(msg);
      // Candidate branches start from the same conversation.
      for (const b of p.branches) if (b.id !== branch.id && !p.messages[b.id]) p.messages[b.id] = structuredClone(p.messages[branch.id]);
      this.emit(id, { type: 'message', run_id, message: structuredClone(msg) });
      this.emit(id, { type: 'run_end', run_id, status: aborted() ? 'aborted' : 'done' });
    } catch (e) {
      this.emit(id, { type: 'run_end', run_id, status: 'error', error: e instanceof Error ? e.message : String(e) });
    } finally {
      p.running = false;
      this.persist();
    }
  }

  private async runCandidates(p: ProjectState, count: number, group: string, tool: (n: string, l: string, w: () => { ok: boolean; summary: string; rev?: number }, ms?: number) => Promise<{ ok: boolean }>) {
    const h = this.head(p);
    const base = p.dims[h.rev] ?? DEFAULT_DIMS;
    const options: Array<{ label: string; m: BracketDims }> = [
      { label: '加强筋版', m: { ...base, R: 2, T: Math.max(base.T, 4) } },
      { label: '省料版', m: { ...base, T: Math.max(3, base.T - 1), H: Math.max(25, base.H - 10) } },
      { label: '加厚一体版', m: { ...base, T: base.T + 2, R: 0 } },
      { label: '平板版', m: { ...base, H: 0, R: 0 } },
    ].slice(0, count);
    const made: string[] = [];
    for (let i = 0; i < options.length; i++) {
      const o = options[i];
      const bid = uid('br');
      p.branches.push({ id: bid, label: o.label, head_rev: h.rev, active: false, candidate: { group, index: i } });
      await tool('model_apply', `方案 ${String.fromCharCode(65 + i)} · ${o.label}`, () => {
        const r = this.makeRevision(p, clampDims(o.m), { parent: h.rev, branch: bid, source: 'candidate', note: o.label, candidate: { group, index: i, label: `方案 ${String.fromCharCode(65 + i)} · ${o.label}` } });
        this.commit(p, r);
        made.push(`${String.fromCharCode(65 + i)}. ${o.label}：${r.stats.grams} g、${r.stats.print_minutes} 分钟、检查${r.check.status === 'pass' ? '通过' : '有提醒'}`);
        return { ok: true, summary: `v${r.rev}`, rev: r.rev };
      }, 600);
    }
    this.emit(p.id, { type: 'branches', branches: structuredClone(p.branches) });
    return `做了 ${options.length} 个结构方案，都满足需求卡里锁定的尺寸：\n${made.join('\n')}\n在版本带里对比，选一个继续细化。`;
  }

  private async runChat(p: ProjectState, text: string, selection: Selection | undefined, tool: (n: string, l: string, w: () => { ok: boolean; summary: string; rev?: number }, ms?: number) => Promise<{ ok: boolean; rev?: number }>, run_id: string): Promise<string> {
    void run_id;
    const h = this.head(p);
    const base = p.dims[h.rev];
    const printer = this.printerOf(p);

    // First turn on an empty model: draft the spec, then build.
    if (!base) {
      let m = { ...DEFAULT_DIMS };
      const parsed = interpret(text, m, new Set());
      if (parsed.m) m = parsed.m;
      const sz = text.match(/(\d+)\s*[×xX*]\s*(\d+)/);
      if (sz) m = { ...m, L: +sz[1], W: +sz[2] };
      m = clampDims(m);
      const spec = bracketSpec(m, text.slice(0, 60));
      await tool('spec_propose', '起草需求卡', () => {
        const proposal: SpecProposal = { id: uid('sp'), created_at: now(), reason: '根据你的描述起草，确认后锁定的尺寸 AI 不会再改。', patch: { purpose: spec.purpose, dimensions: spec.dimensions, mating: spec.mating, loads: spec.loads }, status: 'pending' };
        p.proposals.push(proposal);
        this.emit(p.id, { type: 'spec_proposal', proposal: structuredClone(proposal) });
        return { ok: true, summary: `${spec.dimensions.length} 个关键尺寸` };
      });
      if (!p.title || p.title === '未命名零件') p.title = 'L 形支架';
      let r!: Revision;
      await tool('model_apply', '生成 Forma-Pipe 代码并求值', () => {
        r = this.makeRevision(p, m, { parent: h.rev, branch: h.branch_id, source: 'agent', note: '初版' });
        this.commit(p, r);
        return { ok: true, summary: `v${r.rev} · ${script(m).split('\n').length} 行 · 水密 ✓`, rev: r.rev };
      }, 700);
      await tool('print_check', '可打印性检查', () => ({ ok: r.check.status === 'pass', summary: r.check.issues.length ? `${r.check.issues.length} 项需处理` : '全部通过' }));
      return `已建模：底板 ${m.L}×${m.W}×${m.T} mm，立板 ${m.H} mm，${m.N} 个 Ø${m.D} 通孔。\n我起草了需求卡，请在上方确认；${r.check.issues.length ? `检查有 ${r.check.issues.length} 项需要处理，已在模型上标出。` : '检查全部通过，建议底板朝下打印。'}`;
    }

    // Fix an issue.
    if (/^修复/.test(text)) {
      const issue = h.check.issues.find((i) => text.includes(i.title)) ?? h.check.issues[0];
      if (!issue) return '当前没有需要修复的问题。';
      const m = { ...base };
      let how = '';
      if (issue.id === 'wall') { m.T = 3.5; how = '厚度加到 3.5 mm'; }
      else if (issue.id === 'root') { m.R = 2; m.T = Math.max(m.T, 4); how = '加 2 条加强筋，根部加厚到 4 mm'; }
      else if (issue.id === 'edge' || issue.id === 'spacing') { m.L = Math.min(200, Math.ceil(2 * layout(m).margin + (layout(m).perRow - 1) * m.D * 2.6)); m.W = Math.max(m.W, Math.ceil(m.D * 6 + m.T)); how = `底板放大到 ${m.L}×${m.W} mm`; }
      else if (issue.id === 'size') { m.L = Math.min(m.L, printer.build_volume_mm[0] - 10); m.H = Math.min(m.H, printer.build_volume_mm[2] - 20); how = '缩小到成型空间内'; }
      const locked = this.lockedParams(p);
      const conflicts = (Object.keys(m) as Array<keyof BracketDims>).filter((k) => m[k] !== base[k] && locked.has(k));
      if (conflicts.length) {
        await tool('model_try', '试算修复方案', () => ({ ok: false, summary: `会改动已锁定的${conflicts.map((k) => PARAM_META[k].label).join('、')}` }));
        return `要修复「${issue.title}」需要改动已锁定的${conflicts.map((k) => PARAM_META[k].label).join('、')}，我没有改。可以在需求卡解锁后再让我修。`;
      }
      const before = this.head(p).stats.grams ?? 0;
      let r!: Revision;
      await tool('model_try', '试算修复方案', () => ({ ok: true, summary: how }));
      await tool('model_apply', how, () => {
        r = this.makeRevision(p, clampDims(m), { parent: h.rev, branch: h.branch_id, source: 'agent', note: `修复：${issue.title}` });
        this.commit(p, r);
        return { ok: true, summary: `v${r.rev}`, rev: r.rev };
      });
      await tool('print_check', '可打印性检查', () => ({ ok: r.check.status !== 'fail', summary: r.check.issues.length ? `${r.check.issues.length} 项需处理` : '全部通过' }));
      const dg = (r.stats.grams ?? 0) - before;
      return `已修复「${issue.title}」：${how}。用料 ${dg >= 0 ? '+' : ''}${dg.toFixed(1)} g。${r.check.issues.length ? `还有 ${r.check.issues.length} 项提醒。` : '检查全部通过。'}`;
    }

    if (/方案|做法|几种/.test(text)) {
      const group = uid('g');
      return this.runCandidates(p, 3, group, tool);
    }

    const parsed = interpret(text, base, this.lockedParams(p), selection);
    if (!parsed.m) {
      await tool('model_query', '读取当前模型', () => ({ ok: true, summary: `v${h.rev} · ${h.stats.bbox_mm.join('×')} mm` }));
      if (parsed.blocked.length) return `${parsed.blocked.join('、')}已在需求卡锁定，我没有改动。需要的话先在需求卡解锁。`;
      return `当前是 v${h.rev}：${h.stats.bbox_mm.join('×')} mm，约 ${h.stats.grams} g、${h.stats.print_minutes} 分钟。\n可以直接说要改什么，例如「孔改成 M5」「立板高 60」「加厚」「加两条加强筋」「给我几个方案」。`;
    }
    let m = parsed.m;
    const steps: string[] = [];
    const lay = layout(m);
    let failed = false;
    if (m.N > 1 && lay.minSpacing < m.D * 2.2) {
      failed = true;
      await tool('model_apply', parsed.notes.join('，'), () => ({ ok: false, summary: `eval 失败：孔间距 ${lay.minSpacing.toFixed(1)} mm 不足` }));
      const locked = this.lockedParams(p);
      if (locked.has('L')) {
        m = { ...m, W: Math.max(m.W, Math.ceil(m.D * 6 + m.T)) };
        steps.push(`长度已锁定，改为把宽度加到 ${m.W} mm`);
      } else {
        const need = Math.min(200, Math.ceil(2 * lay.margin + (lay.perRow - 1) * m.D * 2.5));
        steps.push(`长度 ${m.L} → ${need} mm`);
        m = { ...m, L: need };
      }
    }
    let r!: Revision;
    await tool('model_apply', failed ? `自动修正：${steps.join('；')}` : parsed.notes.join('，'), () => {
      r = this.makeRevision(p, clampDims(m), { parent: h.rev, branch: h.branch_id, source: 'agent', note: parsed.notes.join('，') });
      this.commit(p, r);
      return { ok: true, summary: `v${r.rev} · 水密 ✓`, rev: r.rev };
    });
    await tool('print_check', '可打印性检查', () => ({ ok: r.check.status !== 'fail', summary: r.check.issues.length ? `${r.check.issues.length} 项需处理` : '全部通过' }));
    let out = `已更新：${parsed.notes.join('；')}${steps.length ? `；${steps.join('；')}` : ''}。`;
    if (parsed.blocked.length) out += `${parsed.blocked.join('、')}已锁定，未改动。`;
    out += r.check.issues.length ? `有 ${r.check.issues.length} 项检查需要处理，已在模型上标出。` : '检查全部通过。';
    return out;
  }
}

/** Reads `L = 80  # …` parameter lines written by script(); null if it isn't a bracket script. */
export function dimsFromScript(src: string): BracketDims | null {
  const out: Partial<BracketDims> = {};
  for (const m of src.matchAll(/^\s*([A-Z])\s*=\s*(-?\d+(?:\.\d+)?)/gm)) {
    const k = m[1] as keyof BracketDims;
    if (k in DEFAULT_DIMS) out[k] = +m[2];
  }
  return Object.keys(out).length ? clampDims({ ...DEFAULT_DIMS, ...out }) : null;
}

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8 };
const num = (t: string) => (CN_NUM[t] !== undefined ? CN_NUM[t] : parseFloat(t));

/** Tiny rule-based “LLM”: maps Chinese edit requests to bracket parameter changes. */
export function interpret(text: string, m0: BracketDims, locked: Set<string>, selection?: Selection) {
  const m = { ...m0 };
  const notes: string[] = [];
  const blocked: string[] = [];
  const set = (k: keyof BracketDims, v: number, note: string) => {
    if (locked.has(k) && v !== m0[k]) {
      blocked.push(PARAM_META[k].label);
      return;
    }
    m[k] = v;
    notes.push(note);
  };
  let r: RegExpMatchArray | null;
  if ((r = text.match(/M\s*(\d)/i)) && M_DIAMETER[+r[1]]) set('D', M_DIAMETER[+r[1]], `孔改为 M${r[1]} 通孔（Ø${M_DIAMETER[+r[1]]} mm）`);
  if ((r = text.match(/(\d+|[一二两三四五六七八])\s*个[^孔]{0,6}孔/))) {
    const n = Math.min(8, Math.max(0, Math.round(num(r[1]))));
    set('N', n, `孔数改为 ${n} 个`);
  }
  if ((r = text.match(/(\d+|[一二两三])\s*条?\s*(加强)?筋/))) {
    const n = Math.min(3, Math.max(0, Math.round(num(r[1]))));
    set('R', n, `加强筋 ${n} 条`);
  } else if (/加强筋|加筋/.test(text)) set('R', 2, '加 2 条加强筋');
  if (/(去掉|不要|取消).*筋/.test(text)) set('R', 0, '去掉加强筋');
  if ((r = text.match(/厚\D{0,4}?(\d+(\.\d+)?)/))) set('T', Math.min(15, Math.max(2, +r[1])), `厚度改为 ${r[1]} mm`);
  else if (/加厚/.test(text)) set('T', Math.min(15, m.T + 2), `厚度加到 ${Math.min(15, m.T + 2)} mm`);
  else if (/(变薄|减薄|薄一点)/.test(text)) set('T', Math.max(2, m.T - 1), `厚度减到 ${Math.max(2, m.T - 1)} mm`);
  if (/平板|(不要|去掉|取消).*立板/.test(text)) set('H', 0, '去掉立板');
  else if ((r = text.match(/(立板|高度|高)\D{0,4}?(\d+)/))) set('H', Math.min(120, +r[2]), `立板高度改为 ${r[2]} mm`);
  if ((r = text.match(/长\D{0,4}?(\d+)/))) set('L', Math.min(200, Math.max(30, +r[1])), `长度改为 ${r[1]} mm`);
  if ((r = text.match(/宽\D{0,4}?(\d+)/))) set('W', Math.min(120, Math.max(20, +r[1])), `宽度改为 ${r[1]} mm`);
  if ((r = text.match(/孔径\D{0,4}?(\d+(\.\d+)?)/))) set('D', +r[1], `孔径改为 ${r[1]} mm`);
  if (selection?.part && /(大一点|放大|加大)/.test(text) && selection.part === 'base') set('D', Math.min(9, m.D + 0.5), `选中的孔放大到 Ø${Math.min(9, m.D + 0.5)} mm`);
  return { m: notes.length ? m : null, notes, blocked };
}

export const mockWorkbench: WorkbenchApi = new MockWorkbench();
