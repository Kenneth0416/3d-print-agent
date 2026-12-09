// Workbench state: one open project, its SSE stream, chat, revisions and UI selection.
import { create } from 'zustand';
import { workbench } from '../api';
import { ApiError } from '../api/platformTypes';
import type {
  AgentEvent,
  Branch,
  ChatMessage,
  Issue,
  MaterialInfo,
  PrinterInfo,
  Project,
  Revision,
  RevisionSummary,
  Spec,
  SpecProposal,
  ToolCall,
  ViewSelection,
} from '../api/types';
import { toast } from './toast';

export type RightTab = 'params' | 'check' | 'code';
export type ViewPreset = 'iso' | 'front' | 'top' | 'right';

/** A tool step while the run is still going (no `ok` yet). */
export interface LiveStep extends Omit<ToolCall, 'ok' | 'summary'> {
  ok?: boolean;
  summary?: string;
  running: boolean;
}

export interface LiveRun {
  run_id: string;
  kind: string;
  message_id?: string;
  text: string;
  steps: LiveStep[];
}

interface State {
  projectId: string | null;
  project: Project | null;
  /** Revision currently shown in the viewer (head unless previewing). */
  viewRev: Revision | null;
  revisions: RevisionSummary[];
  messages: ChatMessage[];
  live: LiveRun | null;
  running: boolean;
  connection: 'connecting' | 'open' | 'reconnecting';
  printers: PrinterInfo[];
  materials: MaterialInfo[];
  loading: boolean;
  error: string | null;

  // UI
  tab: RightTab;
  view: ViewPreset;
  /** Bumped on every preset request so the same preset can be re-applied after orbiting. */
  viewSeq: number;
  showIssues: boolean;
  focusIssue: Issue | null;
  selection: ViewSelection | null;
  compare: number[];
  /** Live slider values (before commit). */
  draftParams: Record<string, number>;
  feedbackOpen: boolean;
  exportedRev: number | null;
  /** Comparison view: candidate group or arbitrary versions (UI). */
  comparing: { revs: number[]; group?: string } | null;

  open(id: string, opts?: { title?: string; printer?: string; material?: string; prompt?: string; script?: string; spec?: Spec; savedAt?: string; savedLabel?: string }): Promise<void>;
  close(): void;
  send(text: string): Promise<void>;
  abort(): Promise<void>;
  fixIssue(issue: Issue): Promise<void>;
  askCandidates(count?: number): Promise<void>;
  chooseCandidate(rev: number): Promise<void>;
  setDraftParam(name: string, value: number): void;
  commitParams(): Promise<void>;
  revert(rev: number): Promise<void>;
  previewRev(rev: number | null): Promise<void>;
  updateSpec(spec: Spec): Promise<void>;
  answerProposal(p: SpecProposal, accept: boolean): Promise<void>;
  setPrinter(printer: string, material: string): Promise<void>;
  setTitle(title: string): Promise<void>;
  checkout(branchId: string): Promise<void>;
  toggleCompare(rev: number): void;
  setTab(t: RightTab): void;
  setView(v: ViewPreset): void;
  setShowIssues(v: boolean): void;
  setFocusIssue(i: Issue | null): void;
  setSelection(s: ViewSelection | null): void;
  setFeedbackOpen(v: boolean): void;
  markExported(rev: number): void;
  setComparing(c: { revs: number[]; group?: string } | null): void;
}

let unsubscribe: (() => void) | null = null;
/** Bumped by every open/close so a slow open() for a previous project can't overwrite the current one. */
let openGen = 0;
let committing = false;

const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

export const useWorkbench = create<State>((set, get) => {
  const refreshRevisions = async () => {
    const id = get().projectId;
    if (!id) return;
    try {
      set({ revisions: await workbench.revisions(id) });
    } catch {
      /* keep old list */
    }
  };

  const onEvent = (e: AgentEvent) => {
    const s = get();
    switch (e.type) {
      case 'hello':
        set({ project: e.project, viewRev: s.viewRev && s.viewRev.rev !== s.project?.head.rev ? s.viewRev : e.project.head, running: e.project.running, connection: 'open' });
        void refreshRevisions();
        break;
      case 'run_start':
        set({ running: true, live: { run_id: e.run_id, kind: e.kind, text: '', steps: [] } });
        break;
      case 'text_delta':
        set({ live: s.live ? { ...s.live, message_id: e.message_id, text: s.live.text + e.delta } : s.live });
        break;
      case 'tool_start':
        if (s.live) set({ live: { ...s.live, steps: [...s.live.steps, { call_id: e.call_id, tool: e.tool, label: e.label, running: true }] } });
        break;
      case 'tool_end':
        if (s.live) {
          const exists = s.live.steps.some((x) => x.call_id === e.call_id);
          const step: LiveStep = { call_id: e.call_id, tool: e.tool, label: e.label, ok: e.ok, summary: e.summary, rev: e.rev, image_url: e.image_url, running: false };
          set({ live: { ...s.live, steps: exists ? s.live.steps.map((x) => (x.call_id === e.call_id ? step : x)) : [...s.live.steps, step] } });
        }
        break;
      case 'message': {
        const msgs = s.messages.filter((m) => m.id !== e.message.id && !(m.id.startsWith('local_') && m.role === e.message.role && m.text === e.message.text));
        set({ messages: [...msgs, e.message], live: e.message.role === 'assistant' ? null : s.live });
        break;
      }
      case 'revision': {
        if (!s.project) break;
        const followHead = !s.viewRev || s.viewRev.rev === s.project.head.rev;
        const isActive = s.project.branches.find((b) => b.active)?.id === e.revision.branch_id || !s.project.branches.length;
        if (isActive) set({ project: { ...s.project, head: e.revision }, viewRev: followHead ? e.revision : s.viewRev, draftParams: {} });
        void refreshRevisions();
        break;
      }
      case 'check': {
        if (!s.project) break;
        const patch = (r: Revision | null) => (r && r.rev === e.rev ? { ...r, check: e.check } : r);
        set({ project: { ...s.project, head: patch(s.project.head)! }, viewRev: patch(s.viewRev) });
        void refreshRevisions();
        break;
      }
      case 'spec':
        if (s.project) set({ project: { ...s.project, spec: e.spec } });
        break;
      case 'spec_proposal':
        if (s.project) set({ project: { ...s.project, proposals: [...s.project.proposals.filter((p) => p.id !== e.proposal.id), e.proposal] } });
        break;
      case 'branches':
        if (s.project) set({ project: { ...s.project, branches: e.branches } });
        void refreshRevisions();
        break;
      case 'run_end':
        set({ running: false, live: e.status === 'error' ? null : s.live });
        if (e.status === 'error') toast(e.error ?? 'AI 运行出错', 'error');
        // Some servers only send the final message via GET /messages.
        if (s.projectId) void workbench.messages(s.projectId).then((m) => get().projectId === s.projectId && set({ messages: m, live: null })).catch(() => undefined);
        break;
      default:
        break;
    }
  };

  return {
    projectId: null,
    project: null,
    viewRev: null,
    revisions: [],
    messages: [],
    live: null,
    running: false,
    connection: 'connecting',
    printers: [],
    materials: [],
    loading: false,
    error: null,
    tab: 'params',
    view: 'iso',
    viewSeq: 0,
    showIssues: true,
    focusIssue: null,
    selection: null,
    compare: [],
    draftParams: {},
    feedbackOpen: false,
    exportedRev: null,
    comparing: null,

    async open(id, opts) {
      get().close();
      const gen = ++openGen;
      const stale = () => gen !== openGen;
      set({ projectId: id, loading: true, error: null, project: null, messages: [], revisions: [], live: null, viewRev: null, compare: [], selection: null, focusIssue: null, draftParams: {}, feedbackOpen: false, comparing: null });
      try {
        const [pr, project] = await Promise.all([
          workbench.printers(),
          workbench.getProject(id).catch(async (e) => {
            if (e instanceof ApiError && e.status === 404) return workbench.createProject({ work_id: id, title: opts?.title, printer: opts?.printer, material: opts?.material, script: opts?.script, spec: opts?.spec });
            throw e;
          }),
        ]);
        const messages = await workbench.messages(id);
        if (stale()) return;
        set({ printers: pr.printers, materials: pr.materials, project, viewRev: project.head, running: project.running, messages, loading: false });
        await refreshRevisions();
        if (stale()) return;
        unsubscribe = workbench.subscribe(id, onEvent, (c) => set({ connection: c }));
        // A platform version restored after the agent's head (My works → 版本历史 → 恢复): load it.
        if (opts?.script && opts.savedAt && project.head.rev > 0 && !project.running && opts.script !== project.head.script && Date.parse(opts.savedAt) > Date.parse(project.head.created_at)) {
          try {
            const r = await workbench.load(id, { script: opts.script, spec: opts.spec, note: `载入${opts.savedLabel ?? '保存的版本'}` });
            if (stale()) return;
            set((s) => ({ project: s.project ? { ...s.project, head: r, spec: opts.spec ? { ...opts.spec, version: s.project.spec.version + 1 } : s.project.spec } : s.project, viewRev: r }));
            if (opts.spec) set({ project: await workbench.getProject(id) });
            await refreshRevisions();
            toast(`已载入${opts.savedLabel ?? '保存的版本'}`);
          } catch (e) {
            toast(`未能载入保存的版本：${errMsg(e)}`, 'error');
          }
        }
        // First prompt typed on /new: send it once the empty project is open.
        if (opts?.prompt && project.head.rev === 0 && !messages.length && !project.running) await get().send(opts.prompt);
      } catch (e) {
        if (!stale()) set({ loading: false, error: errMsg(e) });
      }
    },

    close() {
      openGen++;
      unsubscribe?.();
      unsubscribe = null;
      set({ projectId: null });
    },

    async send(text) {
      const { projectId, selection, running } = get();
      if (!projectId || !text.trim() || running) return;
      const local: ChatMessage = { id: `local_${Date.now()}`, role: 'user', text, created_at: new Date().toISOString() };
      set((s) => ({ messages: [...s.messages, local], running: true }));
      try {
        await workbench.sendMessage(projectId, { text, selection: selection ? { part: selection.part, point_mm: selection.point_mm } : undefined });
        set({ selection: null });
      } catch (e) {
        set((s) => ({ running: false, messages: s.messages.filter((m) => m.id !== local.id) }));
        toast(errMsg(e), 'error');
      }
    },

    async abort() {
      const id = get().projectId;
      if (id) await workbench.abort(id).catch((e) => toast(errMsg(e), 'error'));
    },

    async fixIssue(issue) {
      set({ selection: issue.part ? { part: issue.part, label: issue.title } : null });
      await get().send(`修复问题 ${issue.title}`);
    },

    async askCandidates(count = 3) {
      const id = get().projectId;
      if (!id || get().running) return;
      try {
        set({ running: true });
        await workbench.candidates(id, count);
      } catch (e) {
        set({ running: false });
        toast(errMsg(e), 'error');
      }
    },

    async chooseCandidate(rev) {
      const id = get().projectId;
      if (!id) return;
      try {
        const project = await workbench.chooseCandidate(id, rev);
        set({ project, viewRev: project.head, messages: await workbench.messages(id) });
        await refreshRevisions();
        toast(`已选用 ${project.head.candidate?.label ?? 'v' + rev}`);
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    setDraftParam(name, value) {
      set((s) => ({ draftParams: { ...s.draftParams, [name]: value } }));
    },

    async commitParams() {
      const { projectId, project, draftParams } = get();
      if (!projectId || !project || committing) return;
      // Only send values that actually differ from the head.
      const changed = Object.fromEntries(Object.entries(draftParams).filter(([k, v]) => project.head.params.find((p) => p.name === k)?.value !== v));
      if (!Object.keys(changed).length) {
        if (Object.keys(draftParams).length) set({ draftParams: {} });
        return;
      }
      committing = true;
      try {
        const r = await workbench.setParams(projectId, project.head.rev, changed);
        set((s) => ({ project: s.project ? { ...s.project, head: r } : s.project, viewRev: r, draftParams: {} }));
        await refreshRevisions();
      } catch (e) {
        set({ draftParams: {} });
        toast(errMsg(e), 'error');
      } finally {
        committing = false;
      }
    },

    async revert(rev) {
      const id = get().projectId;
      if (!id) return;
      try {
        const r = await workbench.revert(id, rev);
        set((s) => ({ project: s.project ? { ...s.project, head: r } : s.project, viewRev: r }));
        await refreshRevisions();
        toast(`已回到 v${rev}（新版本 v${r.rev}）`);
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    async previewRev(rev) {
      const { projectId, project } = get();
      if (!projectId || !project) return;
      if (rev === null || rev === project.head.rev) return set({ viewRev: project.head });
      try {
        set({ viewRev: await workbench.revision(projectId, rev) });
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    async updateSpec(spec) {
      const id = get().projectId;
      if (!id) return;
      try {
        const r = await workbench.putSpec(id, spec);
        set((s) => ({ project: s.project ? { ...s.project, spec: r.spec } : s.project }));
        // Locks change which params are editable: re-read the head so its `locked` flags follow.
        const fresh = await workbench.getProject(id);
        if (get().projectId !== id) return;
        set((s) => ({ project: fresh, viewRev: !s.viewRev || s.viewRev.rev === fresh.head.rev ? fresh.head : s.viewRev }));
      } catch (e) {
        toast(errMsg(e), 'error');
        if (id) set({ project: await workbench.getProject(id) });
      }
    },

    async answerProposal(p, accept) {
      const id = get().projectId;
      if (!id) return;
      try {
        const r = await workbench.answerProposal(id, p.id, accept);
        set((s) => ({ project: s.project ? { ...s.project, spec: r.spec, proposals: s.project.proposals.map((x) => (x.id === p.id ? r.proposal : x)) } : s.project }));
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    async setPrinter(printer, material) {
      const id = get().projectId;
      if (!id) return;
      try {
        const project = await workbench.patchProject(id, { printer, material });
        set((s) => ({ project: { ...project, head: s.project?.head.rev === project.head.rev ? { ...project.head } : project.head }, viewRev: s.viewRev?.rev === project.head.rev ? project.head : s.viewRev }));
        await workbench.check(id).catch(() => undefined);
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    async setTitle(title) {
      const id = get().projectId;
      if (!id) return;
      try {
        const project = await workbench.patchProject(id, { title });
        set((s) => ({ project: s.project ? { ...s.project, title: project.title } : project }));
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    async checkout(branchId) {
      const id = get().projectId;
      if (!id) return;
      try {
        const project = await workbench.checkout(id, branchId);
        set({ project, viewRev: project.head, messages: await workbench.messages(id) });
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },

    toggleCompare(rev) {
      set((s) => {
        const has = s.compare.includes(rev);
        const next = has ? s.compare.filter((r) => r !== rev) : [...s.compare, rev].slice(-3);
        return { compare: next };
      });
    },
    setTab: (tab) => set({ tab }),
    setView: (view) => set({ view, viewSeq: get().viewSeq + 1 }),
    setShowIssues: (showIssues) => set({ showIssues }),
    setFocusIssue: (focusIssue) => set({ focusIssue, showIssues: focusIssue ? true : get().showIssues }),
    setSelection: (selection) => set({ selection }),
    setFeedbackOpen: (feedbackOpen) => set({ feedbackOpen }),
    markExported: (rev) => set({ exportedRev: rev }),
    setComparing: (comparing) => set({ comparing }),
  };
});

/** Branch helpers for UI. */
export const activeBranch = (p: Project | null): Branch | undefined => p?.branches.find((b) => b.active);
