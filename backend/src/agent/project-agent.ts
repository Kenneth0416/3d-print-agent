import { randomUUID } from "node:crypto";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { EventHub } from "../events.js";
import type { Modeler } from "../modeler.js";
import { applySpecPatch, validateSpec, type SpecPatchWithRemove } from "../spec.js";
import type { ProjectStore, StoredRevision } from "../store/project-store.js";
import type { Branch, ChatMessage, RevisionSource, SpecProposal } from "../types.js";
import type { WorkerClient } from "../worker/types.js";
import { createFormaExtension, type FormaHost } from "./extension.js";
import { BASE_SYSTEM_PROMPT } from "./prompt.js";
import {
  CANDIDATES_ENTRY,
  headOf,
  REV_ENTRY,
  revOfEntry,
  summarize,
  textOf,
  toolLabel,
  transcript,
  type EntryLike,
  type RevDetails,
} from "./state.js";

export type AgentDeps = {
  store: ProjectStore;
  modeler: Modeler;
  worker: WorkerClient;
  events: EventHub;
  modelRuntime: ModelRuntime;
  // biome-ignore lint: pi Model type is generic
  model: any;
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  agentDir: string;
  proposalTimeoutMs?: number;
  /** Abort a run that is still going after this long (default 30 min). */
  maxRunMs?: number;
};

export class BusyError extends Error {
  constructor() {
    super("the agent is already running for this project");
  }
}

type RunKind = "chat" | "candidates" | "fix";

/** One pi AgentSession per project, plus the forma state that lives beside it. */
export class ProjectAgent implements FormaHost {
  session!: AgentSession;
  private headState: RevDetails = { rev: 0, parent: null, script: "", overrides: {} };
  private candidateCtx?: { group: string; index: number; label: string };
  private proposalWaiters = new Map<string, (s: SpecProposal["status"]) => void>();
  private run?: { id: string; kind: RunKind; aborted: boolean; timer?: NodeJS.Timeout };
  private currentMessageId?: string;
  private toolArgs = new Map<string, Record<string, unknown>>();
  private unsubscribe?: () => void;
  lastUsed = Date.now();

  readonly store: ProjectStore;
  readonly modeler: Modeler;
  readonly worker: WorkerClient;
  readonly events: EventHub;

  constructor(
    readonly projectId: string,
    private deps: AgentDeps,
  ) {
    this.store = deps.store;
    this.modeler = deps.modeler;
    this.worker = deps.worker;
    this.events = deps.events;
  }

  async init(): Promise<void> {
    const cwd = this.store.dir(this.projectId);
    const sessionDir = this.store.sessionDir(this.projectId);
    const existing = await this.store.hasSessionFile(this.projectId);
    const sessionManager = existing ? SessionManager.open(existing, sessionDir, cwd) : SessionManager.create(cwd, sessionDir);
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true },
      retry: { enabled: true, maxRetries: 2 },
    });
    // Only the inline forma extension: no discovery from agentDir/extensions or <cwd>/.pi/extensions,
    // no settings.json packages (in-memory settings), no built-ins (mcp, codemode, tool-search).
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: this.deps.agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["mcp", "codemode", "tool-search", "llama.cpp"],
      systemPrompt: BASE_SYSTEM_PROMPT,
      extensionFactories: [{ name: "forma", factory: createFormaExtension(this) } as never],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd,
      agentDir: this.deps.agentDir,
      model: this.deps.model,
      thinkingLevel: this.deps.thinkingLevel ?? "medium",
      modelRuntime: this.deps.modelRuntime,
      resourceLoader,
      sessionManager,
      settingsManager,
      noTools: "builtin",
    });
    this.session = session;
    await session.bindExtensions({});
    this.syncFromBranch(this.branch());
    this.unsubscribe = session.subscribe((e) => this.onSessionEvent(e));
  }

  dispose() {
    if (this.run) clearTimeout(this.run.timer);
    this.unsubscribe?.();
    for (const w of this.proposalWaiters.values()) w("pending");
    this.session?.dispose();
  }

  // ---------------------------------------------------------------- FormaHost
  head(): RevDetails {
    return this.headState;
  }

  syncFromBranch(branch: EntryLike[]): void {
    this.headState = headOf(branch).details;
  }

  onAgentCommit(r: StoredRevision): void {
    this.headState = { rev: r.rev, parent: r.parent, script: r.script, overrides: r.overrides, source: r.source };
    this.lastUsed = Date.now();
    // the tool result entry is written after execute returns; the branch id follows on the next read
    this.events.emit(this.projectId, "revision", { revision: this.modeler.toRevision(this.projectId, r, this.leafId()) });
  }

  candidate() {
    return this.candidateCtx;
  }

  async createProposal(p: { reason: string; patch: SpecPatchWithRemove }): Promise<SpecProposal> {
    const proposal: SpecProposal = {
      id: randomUUID().slice(0, 8),
      created_at: new Date().toISOString(),
      reason: p.reason,
      patch: p.patch,
      status: "pending",
    };
    await this.store.updateMeta(this.projectId, (m) => {
      m.proposals = [...m.proposals.filter((x) => x.status === "pending").slice(-9), proposal];
    });
    this.events.emit(this.projectId, "spec_proposal", { proposal });
    return proposal;
  }

  waitForProposal(id: string, signal?: AbortSignal, timeoutMs = this.deps.proposalTimeoutMs ?? 10 * 60_000) {
    return new Promise<SpecProposal["status"]>((resolve) => {
      const done = (s: SpecProposal["status"]) => {
        clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
        this.proposalWaiters.delete(id);
        resolve(s);
      };
      const onAbort = () => done("pending");
      const t = setTimeout(() => done("pending"), timeoutMs);
      signal?.addEventListener("abort", onAbort);
      this.proposalWaiters.set(id, done);
    });
  }

  /** User answers a proposal from the UI. */
  async decideProposal(id: string, accept: boolean) {
    let proposal: SpecProposal | undefined;
    const meta = await this.store.updateMeta(this.projectId, (m) => {
      proposal = m.proposals.find((p) => p.id === id);
      if (!proposal) throw Object.assign(new Error("proposal not found"), { statusCode: 404 });
      if (proposal.status !== "pending") throw Object.assign(new Error(`proposal already ${proposal.status}`), { statusCode: 409 });
      if (accept) {
        const next = applySpecPatch(m.spec, proposal.patch as SpecPatchWithRemove);
        const errs = validateSpec(next);
        if (errs.length) throw Object.assign(new Error(`proposal makes an invalid spec: ${errs.join("; ")}`), { statusCode: 422 });
        m.spec = next;
      }
      proposal.status = accept ? "accepted" : "rejected";
    });
    this.proposalWaiters.get(id)?.(accept ? "accepted" : "rejected");
    this.events.emit(this.projectId, "spec_proposal", { proposal });
    if (accept) this.events.emit(this.projectId, "spec", { spec: meta.spec });
    return { spec: meta.spec, proposal: proposal! };
  }

  // ---------------------------------------------------------------- session views
  branch(): EntryLike[] {
    return this.session.sessionManager.getBranch() as unknown as EntryLike[];
  }

  leafId(): string {
    return this.session.sessionManager.getLeafId() ?? "root";
  }

  get running(): boolean {
    return !!this.run;
  }

  messages(): ChatMessage[] {
    return transcript(this.branch());
  }

  branches(): Branch[] {
    const sm = this.session.sessionManager;
    const entries = sm.getEntries() as unknown as EntryLike[];
    const hasChild = new Set(entries.map((e) => e.parentId).filter(Boolean) as string[]);
    const leaves = entries.filter((e) => !hasChild.has(e.id));
    const active = sm.getLeafId();
    const byHead = new Map<number, Branch & { t: number }>();
    for (const leaf of leaves) {
      const b = sm.getBranch(leaf.id) as unknown as EntryLike[];
      const head = headOf(b);
      const t = Date.parse(leaf.timestamp ?? "") || 0;
      const isActive = leaf.id === active;
      // labels sit on entries inside the branch (a label change is itself appended as an entry)
      let label: string | undefined;
      for (let i = b.length - 1; i >= 0 && !label; i--) label = sm.getLabel(b[i].id);
      const cm = label ? /^方案 ([A-Z]) · (\w+)$/.exec(label) : null;
      const cand = cm ? { group: cm[2], index: cm[1].charCodeAt(0) - 64 } : undefined;
      const prev = byHead.get(head.details.rev);
      if (prev && !isActive && (prev.active || prev.t >= t)) continue;
      byHead.set(head.details.rev, {
        id: leaf.id,
        label,
        head_rev: head.details.rev,
        active: isActive,
        t,
        candidate: cand,
      });
    }
    if (!active && !byHead.size) return [{ id: "root", head_rev: 0, active: true }];
    return [...byHead.values()].sort((a, b) => b.t - a.t).map(({ t: _t, ...b }) => b);
  }

  /** Entry id that committed a given rev (any branch). */
  entryOfRev(rev: number): string | undefined {
    for (const e of this.session.sessionManager.getEntries() as unknown as EntryLike[]) {
      if (revOfEntry(e)?.rev === rev) return e.id;
    }
    return undefined;
  }

  /** Switch the active branch to the newest leaf that contains `entryId`. */
  async checkout(entryId: string): Promise<void> {
    this.beginMutation();
    try {
      await this.doCheckout(entryId);
    } finally {
      this.mutating = false;
    }
  }

  private async doCheckout(entryId: string): Promise<void> {
    const sm = this.session.sessionManager;
    if (!sm.getEntry(entryId)) throw Object.assign(new Error("branch not found"), { statusCode: 404 });
    const entries = sm.getEntries() as unknown as EntryLike[];
    const hasChild = new Set(entries.map((e) => e.parentId).filter(Boolean) as string[]);
    let target = entryId;
    let best = -1;
    for (const leaf of entries.filter((e) => !hasChild.has(e.id))) {
      const ids = (sm.getBranch(leaf.id) as unknown as EntryLike[]).map((e) => e.id);
      if (!ids.includes(entryId)) continue;
      const t = Date.parse(leaf.timestamp ?? "") || 0;
      if (t > best) {
        best = t;
        target = leaf.id;
      }
    }
    if (target !== sm.getLeafId()) await this.session.navigateTree(target, { summarize: false });
    this.syncFromBranch(this.branch());
    await this.emitHead();
    this.events.emit(this.projectId, "branches", { branches: this.branches() });
  }

  private async emitHead() {
    const r = await this.store.getRevision(this.projectId, this.headState.rev);
    if (r) this.events.emit(this.projectId, "revision", { revision: this.modeler.toRevision(this.projectId, r, this.leafId()) });
  }

  // ---------------------------------------------------------------- user-side commits
  /**
   * Slider commits and reverts from the UI. Recorded in the session as a custom entry the model does not see.
   * Serialized with runs, checkouts and other commits: `build` sees the head as it is inside the guard,
   * and `expectedBase` rejects a commit made against an older head.
   */
  async commitUser(
    build: (head: RevDetails) => { script: string; overrides: Record<string, number> },
    source: RevisionSource,
    note: string,
    expectedBase?: number,
  ) {
    this.beginMutation();
    try {
      const head = this.headState;
      if (expectedBase !== undefined && expectedBase !== head.rev)
        throw Object.assign(new Error(`base_rev r${expectedBase} is not the head (r${head.rev})`), { statusCode: 409, code: "stale" });
      const state = build(head);
      const res = await this.modeler.commit({
        projectId: this.projectId,
        script: state.script,
        overrides: state.overrides,
        parent: head.rev,
        source,
        note,
      });
      if (!res.ok) return res;
      const r = res.revision;
      this.session.sessionManager.appendCustomEntry(REV_ENTRY, {
        rev: r.rev,
        parent: r.parent,
        script: r.script,
        overrides: r.overrides,
        source,
      } satisfies RevDetails);
      this.headState = { rev: r.rev, parent: r.parent, script: r.script, overrides: r.overrides, source };
      this.events.emit(this.projectId, "revision", { revision: this.modeler.toRevision(this.projectId, r, this.leafId()) });
      return res;
    } finally {
      this.mutating = false;
    }
  }

  /** One mutation at a time per project: agent runs, user commits, branch checkouts. */
  private mutating = false;
  private beginMutation() {
    if (this.run || this.mutating || this.session.isStreaming) throw new BusyError();
    this.mutating = true;
  }

  // ---------------------------------------------------------------- runs
  /** Start a chat run. Resolves when the run is accepted; the run continues in the background. */
  startChat(text: string, kind: RunKind = "chat"): string {
    if (this.run || this.mutating || this.session.isStreaming) throw new BusyError();
    const id = randomUUID();
    this.run = { id, kind, aborted: false, timer: this.runTimer() };
    this.events.emit(this.projectId, "run_start", { run_id: id, kind });
    void this.session
      .prompt(text, { expandPromptTemplates: false })
      .then(() => this.finishRun(id))
      .catch((e: Error) => this.finishRun(id, e));
    return id;
  }

  /** Build `count` structurally different options, each on its own /tree branch from the current point. */
  startCandidates(count: number, brief?: string): { run_id: string; group: string } {
    if (this.run || this.mutating || this.session.isStreaming) throw new BusyError();
    const id = randomUUID();
    const group = randomUUID().slice(0, 8);
    this.run = { id, kind: "candidates", aborted: false, timer: this.runTimer() };
    this.events.emit(this.projectId, "run_start", { run_id: id, kind: "candidates" });
    void (async () => {
      const sm = this.session.sessionManager;
      const base = sm.appendCustomEntry(CANDIDATES_ENTRY, { group, count, brief });
      try {
        for (let i = 1; i <= count; i++) {
          if (this.run?.aborted) break;
          if (i > 1) {
            await this.session.navigateTree(base, { summarize: false });
            this.syncFromBranch(this.branch());
          }
          const label = `方案 ${String.fromCharCode(64 + i)}`;
          this.candidateCtx = { group, index: i, label };
          await this.session.prompt(
            `[候选方案 ${label}，共 ${count} 个] ${brief ?? "按需求卡设计"}。\n` +
              `请做一个与其他方案在结构上明显不同的设计（例如不同的支撑方式、连接方式或成型方向），满足需求卡，用 model_apply 提交，然后 print_check。最后用一句话说明这个方案的取舍。`,
            { expandPromptTemplates: false },
          );
          const leaf = sm.getLeafId();
          if (leaf) sm.appendLabelChange(leaf, `${label} · ${group}`);
          this.events.emit(this.projectId, "branches", { branches: this.branches() });
        }
        this.finishRun(id);
      } catch (e) {
        this.finishRun(id, e as Error);
      } finally {
        this.candidateCtx = undefined;
      }
    })();
    return { run_id: id, group };
  }

  /** Runs keep going when the browser goes away; cap their wall-clock time (and LLM spend). */
  private runTimer(): NodeJS.Timeout {
    const t = setTimeout(() => void this.abort().catch(() => {}), this.deps.maxRunMs ?? 30 * 60_000);
    t.unref();
    return t;
  }

  async abort() {
    if (!this.run) return;
    this.run.aborted = true;
    for (const w of this.proposalWaiters.values()) w("pending");
    await this.session.abort();
  }

  private finishRun(id: string, err?: Error) {
    if (this.run?.id !== id) return;
    const aborted = this.run.aborted;
    clearTimeout(this.run.timer);
    this.run = undefined;
    this.lastUsed = Date.now();
    this.syncFromBranch(this.branch());
    this.events.emit(this.projectId, "run_end", {
      run_id: id,
      status: err ? "error" : aborted ? "aborted" : "done",
      error: err ? publicError(err) : undefined,
    });
    this.events.emit(this.projectId, "branches", { branches: this.branches() });
  }

  private onSessionEvent(e: AgentSessionEvent) {
    const runId = this.run?.id;
    switch (e.type) {
      case "message_start": {
        const m = e.message as { role?: string };
        if (m.role === "assistant") this.currentMessageId = randomUUID();
        break;
      }
      case "message_update": {
        const ev = e.assistantMessageEvent as { type: string; delta?: string };
        if (ev.type === "text_delta" && ev.delta)
          this.events.emit(this.projectId, "text_delta", { run_id: runId, message_id: this.currentMessageId, delta: ev.delta });
        break;
      }
      case "message_end": {
        const m = e.message as { role?: string; content?: unknown; timestamp?: number };
        if (m.role !== "assistant" && m.role !== "user") break;
        const text = textOf(m.content);
        if (!text) break;
        const message: ChatMessage = {
          id: m.role === "assistant" ? (this.currentMessageId ?? randomUUID()) : randomUUID(),
          role: m.role,
          text,
          created_at: new Date(m.timestamp ?? Date.now()).toISOString(),
        };
        this.events.emit(this.projectId, "message", { run_id: runId, message });
        break;
      }
      case "tool_execution_start":
        this.toolArgs.set(e.toolCallId, e.args);
        this.events.emit(this.projectId, "tool_start", {
          run_id: runId,
          call_id: e.toolCallId,
          tool: e.toolName,
          label: toolLabel(e.toolName, e.args),
        });
        break;
      case "tool_execution_end": {
        const result = e.result as { content?: unknown; details?: { rev?: number; image_key?: string } } | undefined;
        const details = result?.details;
        const args = this.toolArgs.get(e.toolCallId);
        this.toolArgs.delete(e.toolCallId);
        this.events.emit(this.projectId, "tool_end", {
          run_id: runId,
          call_id: e.toolCallId,
          tool: e.toolName,
          label: toolLabel(e.toolName, args),
          ok: !e.isError,
          summary: summarize(textOf(result?.content)),
          rev: (e.toolName === "model_apply" || e.toolName === "params_set") && !e.isError ? details?.rev : undefined,
          image_url: details?.image_key ? `/api/agent/projects/${this.projectId}/renders/${details.image_key}.png` : undefined,
        });
        break;
      }
      default:
        break;
    }
  }
}

function publicError(e: Error): string {
  const first = (e.message || String(e)).split("\n")[0];
  if (/no api key/i.test(first)) return "LLM API key is not configured on the server (set ANTHROPIC_API_KEY or FORMA_MODEL).";
  return first.slice(0, 500);
}
