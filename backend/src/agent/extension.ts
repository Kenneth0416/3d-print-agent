import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";
import type { EventHub } from "../events.js";
import type { EvalOutcome, Modeler } from "../modeler.js";
import { formatAcceptance, renderSpecCard, type SpecPatchWithRemove } from "../spec.js";
import type { ProjectMeta, ProjectStore, StoredRevision } from "../store/project-store.js";
import type { AcceptanceItem, SpecProposal } from "../types.js";
import type { RenderView, WorkerClient } from "../worker/types.js";
import { agentSeenRev, COMMIT_TOOLS, headOf, STATE_MESSAGE, type EntryLike, type RevDetails } from "./state.js";

/** What the extension needs from its host (one ProjectAgent per project). */
export interface FormaHost {
  readonly projectId: string;
  readonly store: ProjectStore;
  readonly modeler: Modeler;
  readonly worker: WorkerClient;
  readonly events: EventHub;
  head(): RevDetails;
  /** Called after a commit by an agent tool. */
  onAgentCommit(rev: StoredRevision): void;
  /** Recompute head from the branch (session start, /tree navigation). */
  syncFromBranch(branch: EntryLike[]): void;
  candidate(): { group: string; index: number; label: string } | undefined;
  createProposal(p: { reason: string; patch: SpecPatchWithRemove }): Promise<SpecProposal>;
  waitForProposal(id: string, signal?: AbortSignal, timeoutMs?: number): Promise<SpecProposal["status"]>;
}

const MAX_CONTENT = 4000;

function clip(s: string, max = MAX_CONTENT): string {
  return s.length > max ? `${s.slice(0, max)}\n…(truncated)` : s;
}

/** structuredContent must be plain JSON. */
function json(x: unknown): any {
  return JSON.parse(JSON.stringify(x));
}

function text(t: string) {
  return [{ type: "text" as const, text: clip(t) }];
}

/** Apply exact-match edits; each oldText must occur exactly once. */
export function applyEdits(script: string, edits: { oldText: string; newText: string }[]): string {
  let s = script;
  for (const [i, e] of edits.entries()) {
    if (!e.oldText) throw new Error(`edit ${i + 1}: oldText is empty`);
    const first = s.indexOf(e.oldText);
    if (first < 0) throw new Error(`edit ${i + 1}: oldText not found in the current script (rev may have changed; query the script again)`);
    if (s.indexOf(e.oldText, first + 1) >= 0) throw new Error(`edit ${i + 1}: oldText occurs more than once; include more context`);
    s = s.slice(0, first) + e.newText + s.slice(first + e.oldText.length);
  }
  return s;
}

type Pending = { state: { script: string; overrides: Record<string, number>; parent: number; note: string }; outcome: EvalOutcome };

function describeEval(outcome: Extract<EvalOutcome, { ok: true }>, prev: StoredRevision | undefined): string {
  const ev = outcome.ev;
  const lines: string[] = [];
  const parts = Object.entries(ev.parts ?? {});
  lines.push(`parts: ${parts.map(([n, p]) => `${n} ${p.size_mm.map((x) => +x.toFixed(2)).join("×")}mm${p.watertight ? "" : " (NOT watertight)"}`).join("; ")}`);
  const size = ev.bbox_mm.size.map((x) => +x.toFixed(2)).join(" × ");
  const prevSize = prev?.stats.bbox_mm?.map((x) => +x.toFixed(2)).join(" × ");
  lines.push(`bbox ${size} mm${prevSize && prevSize !== size ? ` (was ${prevSize})` : ""}; volume ${(ev.volume_mm3 / 1000).toFixed(2)} cm³`);
  const lint = (ev.lint ?? []).filter((l) => l.severity !== "info").slice(0, 3);
  if (lint.length) lines.push(`lint: ${lint.map((l) => `${l.severity}: ${l.message}`).join(" | ")}`);
  if (ev.warnings?.length) lines.push(`warnings: ${ev.warnings.slice(0, 3).join(" | ")}`);
  return lines.join("\n");
}

export function createFormaExtension(host: FormaHost) {
  return (pi: ExtensionAPI) => {
    const pending = new Map<string, Pending>();
    let needStateCard = false;
    let settleNudged = false;
    let lastAcceptance: AcceptanceItem[] = [];

    const meta = async (): Promise<ProjectMeta> => {
      const m = await host.store.getMeta(host.projectId);
      if (!m) throw new Error("project not found");
      return m;
    };

    const branchOf = (ctx: ExtensionContext) => ctx.sessionManager.getBranch() as unknown as EntryLike[];

    // ---- session / state ----------------------------------------------------------
    pi.on("session_start", async (_e, ctx) => host.syncFromBranch(branchOf(ctx)));
    pi.on("session_tree", async (_e, ctx) => {
      host.syncFromBranch(branchOf(ctx));
      needStateCard = true;
    });
    pi.on("agent_start", async () => {
      settleNudged = false;
    });

    // ---- prompt: language guide + requirement card as cache-friendly sections --------
    pi.on("before_agent_start", async (event, ctx) => {
      const m = await meta();
      const guide = await host.worker.languageGuide();
      const calibration = m.calibration.find((c) => c.printer === m.printer);
      event.systemPromptOptions.sections ??= {};
      if (guide) event.systemPromptOptions.sections.forma_language = guide;
      event.systemPromptOptions.sections.requirements = renderSpecCard(m.spec, {
        printer: m.printer,
        material: m.material,
        calibration,
      });
      // Tell the model when the model changed outside its own tools (sliders, revert, branch switch, compaction).
      const head = host.head();
      const seen = agentSeenRev(branchOf(ctx));
      if (needStateCard || (seen !== undefined && seen !== head.rev) || (seen === undefined && head.rev > 0)) {
        needStateCard = false;
        const r = await host.store.getRevision(host.projectId, head.rev);
        return {
          message: {
            customType: STATE_MESSAGE,
            content: await stateCard(r),
            display: false,
            details: { rev: head.rev },
          },
        };
      }
      return undefined;
    });

    async function stateCard(r: StoredRevision | undefined): Promise<string> {
      if (!r || r.rev === 0 || !r.script) return "[workbench state] The model is empty (r0). Start with model_apply {script}.";
      const params = r.params.map((p) => `${p.name}=${p.value}${p.unit ?? ""}`).join(", ");
      const failing = r.acceptance.filter((a) => !a.pass).map((a) => a.label);
      return [
        `[workbench state] Current model is r${r.rev} (${r.source}${r.note ? `: ${r.note}` : ""}).`,
        params ? `Parameters: ${params}` : "",
        `Bounding box ${r.stats.bbox_mm.map((x) => +x.toFixed(2)).join(" × ")} mm.`,
        failing.length ? `Failing acceptance: ${failing.join(", ")}` : "Acceptance: all pass.",
        r.check.status !== "pending" ? `Last print check: ${r.check.status} (${r.check.issues.length} issues).` : "",
        "Use model_query what=script to read the script before editing.",
      ]
        .filter(Boolean)
        .join("\n");
    }

    // ---- compaction: keep the spec and model state verbatim ---------------------------
    pi.on("session_before_compact", async (event, ctx) => {
      needStateCard = true;
      const model = ctx.model;
      if (!model) return undefined;
      const { preparation, signal } = event;
      const m = await meta();
      const r = await host.store.getRevision(host.projectId, host.head().rev);
      const card = renderSpecCard(m.spec, { printer: m.printer, material: m.material });
      const conversation = serializeConversation(convertToLlm([...preparation.messagesToSummarize, ...preparation.turnPrefixMessages]));
      const prompt = `Summarize this CAD modeling conversation so work can continue. Keep: the user's goals and preferences, decisions and their reasons, design alternatives rejected, open questions, and what to do next. Do not restate numbers that are in the requirement card or model state below; they are kept separately.${
        preparation.previousSummary ? `\n\nPrevious summary:\n${preparation.previousSummary}` : ""
      }\n\n<conversation>\n${conversation}\n</conversation>`;
      try {
        const res = await ctx.modelRegistry.complete(
          model,
          { messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }] },
          { maxTokens: 4096, signal, cacheRetention: "none", sessionId: randomUUID() },
        );
        const summary = res.content
          .filter((c): c is { type: "text"; text: string } => c.type === "text")
          .map((c) => c.text)
          .join("\n")
          .trim();
        if (!summary) return undefined;
        return {
          compaction: {
            summary: `${summary}\n\n## Requirement card (verbatim, authoritative)\n${card}\n\n## Model state\n${await stateCard(r)}`,
            firstKeptEntryId: preparation.firstKeptEntryId,
            tokensBefore: preparation.tokensBefore,
            usage: res.usage,
          },
        };
      } catch {
        return undefined; // fall back to pi's default compaction; the spec is re-sent in the system prompt anyway
      }
    });

    // ---- tool gate: no shell/fs; locks enforced on measured geometry -------------------
    const OUR_TOOLS = new Set(["model_apply", "params_set", "model_query", "model_view", "print_check", "model_try", "spec_propose"]);

    async function resolveNext(toolName: string, input: Record<string, unknown>): Promise<Pending["state"]> {
      const head = host.head();
      const note = String(input.note ?? "");
      if (toolName === "params_set") {
        const values = (input.values ?? {}) as Record<string, number>;
        if (!head.script) throw new Error("the model is empty; create it with model_apply first");
        const r = await host.store.getRevision(host.projectId, head.rev);
        const known = new Set((r?.params ?? []).map((p) => p.name));
        const unknown = Object.keys(values).filter((k) => !known.has(k));
        if (unknown.length) throw new Error(`unknown parameter(s): ${unknown.join(", ")}. Known: ${[...known].join(", ") || "(none)"}`);
        for (const [k, v] of Object.entries(values)) if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${k} must be a number`);
        return {
          script: head.script,
          overrides: { ...head.overrides, ...values },
          parent: head.rev,
          note: note || `参数 ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(", ")}`,
        };
      }
      // model_apply
      const modes = ["edits", "script", "revert_to"].filter((k) => input[k] !== undefined);
      if (modes.length !== 1) throw new Error("model_apply needs exactly one of edits, script, revert_to");
      if (input.revert_to !== undefined) {
        const target = await host.store.getRevision(host.projectId, Number(input.revert_to));
        if (!target || !target.script) throw new Error(`revision r${input.revert_to} not found`);
        return { script: target.script, overrides: target.overrides, parent: head.rev, note: note || `回退到 r${target.rev}` };
      }
      const script =
        input.script !== undefined
          ? String(input.script)
          : applyEdits(head.script, input.edits as { oldText: string; newText: string }[]);
      // keep slider overrides for parameters that still exist
      let overrides: Record<string, number> = {};
      if (Object.keys(head.overrides).length) {
        const ps = await host.worker.params(script);
        if (Array.isArray(ps)) {
          const names = new Set(ps.map((p) => p.name));
          overrides = Object.fromEntries(Object.entries(head.overrides).filter(([k]) => names.has(k)));
        }
      }
      return { script, overrides, parent: head.rev, note };
    }

    pi.on("tool_call", async (event, ctx) => {
      if (!OUR_TOOLS.has(event.toolName)) {
        return { block: true, reason: `${event.toolName} is not available in the forma workbench` };
      }
      if (!COMMIT_TOOLS.has(event.toolName)) return undefined;
      let state: Pending["state"];
      try {
        state = await resolveNext(event.toolName, event.input as Record<string, unknown>);
      } catch (e) {
        return { block: true, reason: (e as Error).message };
      }
      const outcome = await host.modeler.evaluate(await meta(), state.script, state.overrides, {
        glb: true,
        thumb: true,
        signal: ctx.signal,
      });
      if (outcome.ok && outcome.locked_failures.length) {
        return {
          block: true,
          reason:
            `Rejected: locked dimension(s) would break — ` +
            outcome.locked_failures.map((f) => `${f.label} measured ${f.measured} mm, required ${f.expected}`).join("; ") +
            `. Nothing was committed. Keep the locked sizes, or if the user's request truly needs a change, call spec_propose.`,
        };
      }
      pending.set(event.toolCallId, { state, outcome });
      return undefined;
    });

    // ---- acceptance attached to every committing result -------------------------------
    pi.on("tool_result", async (event) => {
      if (!COMMIT_TOOLS.has(event.toolName) || event.isError) return undefined;
      const acc = (event.details as { acceptance?: AcceptanceItem[] } | undefined)?.acceptance;
      if (!acc) return undefined;
      lastAcceptance = acc;
      return {
        content: [...event.content, { type: "text" as const, text: `\n${formatAcceptance(acc)}` }],
        structuredContent: event.structuredContent,
      };
    });

    // one extra turn when acceptance fails at the end of a run, at most once per run
    pi.on("agent_before_settle", async (event) => {
      if (settleNudged) return undefined;
      const failing = lastAcceptance.filter((a) => !a.pass);
      if (!failing.length) return undefined;
      settleNudged = true;
      lastAcceptance = [];
      return {
        entries: [
          ...event.entries,
          {
            type: "custom_message" as const,
            customType: "forma-acceptance",
            content: `Acceptance still failing on the current model: ${failing
              .map((f) => `${f.label} measured ${f.measured ?? "?"}, required ${f.expected}`)
              .join("; ")}. Fix it now if it is in scope; otherwise tell the user plainly why it is left failing.`,
            display: false,
          },
        ],
        continue: true,
      };
    });

    // ---- tools ----------------------------------------------------------------------
    async function commitFromPending(toolCallId: string, toolName: string, params: Record<string, unknown>, signal?: AbortSignal) {
      let p = pending.get(toolCallId);
      pending.delete(toolCallId);
      if (!p) {
        // tool_call gate did not run (should not happen) — evaluate now
        const state = await resolveNext(toolName, params);
        p = { state, outcome: await host.modeler.evaluate(await meta(), state.script, state.overrides, { glb: true, thumb: true, signal }) };
      }
      const prev = await host.store.getRevision(host.projectId, p.state.parent);
      if (!p.outcome.ok) {
        const e = p.outcome.error;
        return {
          content: text(`Evaluation failed (${e.kind})${e.line ? ` at line ${e.line}${e.col ? `:${e.col}` : ""}` : ""}: ${e.error}\nNothing was committed; the model is still r${p.state.parent}.`),
          details: undefined,
          isError: true,
        };
      }
      const cand = host.candidate();
      const res = await host.modeler.commit({
        projectId: host.projectId,
        script: p.state.script,
        overrides: p.state.overrides,
        parent: p.state.parent,
        source: cand ? "candidate" : "agent",
        note: p.state.note,
        candidate: cand,
        pre: p.outcome.ev,
        signal,
      });
      if (!res.ok) {
        return { content: text(`Not committed: ${res.error.error}`), details: undefined, isError: true };
      }
      const r = res.revision;
      host.onAgentCommit(r);
      const details: RevDetails & { acceptance: AcceptanceItem[] } = {
        rev: r.rev,
        parent: r.parent,
        script: r.script,
        overrides: r.overrides,
        source: r.source,
        acceptance: r.acceptance,
      };
      return {
        content: text(`Committed r${r.rev} (parent r${r.parent}).\n${describeEval(p.outcome, prev)}`),
        structuredContent: json({
          rev: r.rev,
          ok: true,
          parts: r.parts.map((x) => x.name),
          bbox_mm: r.stats.bbox_mm,
          params: Object.fromEntries(r.params.map((x) => [x.name, x.value])),
          acceptance: r.acceptance.map((a) => ({ id: a.id, pass: a.pass, measured: a.measured })),
        }),
        details,
      };
    }

    pi.registerTool({
      name: "model_apply",
      label: "Apply model change",
      description:
        "Change the Forma-Pipe script and re-evaluate it from scratch. Give exactly one of: edits (exact oldText→newText replacements on the current script), script (full replacement), or revert_to (a revision number). A failed evaluation or a broken locked dimension commits nothing.",
      promptSnippet: "Edit the model script (structural changes) and commit a new revision",
      promptGuidelines: [
        "Use model_apply for structural changes and new geometry; use params_set when only parameter values change.",
        "Before model_apply with edits, read the current script with model_query what=script so oldText matches exactly.",
      ],
      parameters: Type.Object({
        edits: Type.Optional(Type.Array(Type.Object({ oldText: Type.String(), newText: Type.String() }), { minItems: 1 })),
        script: Type.Optional(Type.String({ description: "Full new script" })),
        revert_to: Type.Optional(Type.Integer({ minimum: 0 })),
        note: Type.String({ description: "One line: what changed and why (shown in the version strip)" }),
      }),
      executionMode: "sequential",
      async execute(toolCallId, params, signal) {
        return commitFromPending(toolCallId, "model_apply", params as Record<string, unknown>, signal);
      },
    });

    pi.registerTool({
      name: "params_set",
      label: "Set parameters",
      description: "Set numeric parameter values (overrides) on the current script and commit a new revision. Values must stay within each parameter's declared bounds.",
      promptSnippet: "Change parameter values without editing the script",
      promptGuidelines: ["Use params_set for pure numeric tweaks of declared parameters; it is cheaper and keeps the script unchanged."],
      parameters: Type.Object({
        values: Type.Record(Type.String(), Type.Number(), { description: "parameter name → value" }),
        note: Type.Optional(Type.String()),
      }),
      executionMode: "sequential",
      async execute(toolCallId, params, signal) {
        return commitFromPending(toolCallId, "params_set", params as Record<string, unknown>, signal);
      },
    });

    pi.registerTool({
      name: "model_query",
      label: "Query model",
      description:
        "Read facts about the model without changing it. what: summary | script | params | history | part | lint | section (part, z) | clearance (a, b) | features (part?). Defaults to the current revision; pass rev to inspect an older one.",
      promptSnippet: "Read the script, parameters, sizes, sections, clearances",
      promptGuidelines: ["Use model_query for numbers (sizes, sections, clearances) before reaching for model_view images."],
      parameters: Type.Object({
        what: StringEnum(["summary", "script", "params", "history", "part", "lint", "section", "clearance", "features"] as const),
        rev: Type.Optional(Type.Integer({ minimum: 0 })),
        part: Type.Optional(Type.String()),
        z: Type.Optional(Type.Number()),
        a: Type.Optional(Type.String()),
        b: Type.Optional(Type.String()),
      }),
      async execute(_id, params, signal) {
        const rev = params.rev ?? host.head().rev;
        const r = await host.store.getRevision(host.projectId, rev);
        if (!r) throw new Error(`revision r${rev} not found`);
        switch (params.what) {
          case "script": {
            const numbered = r.script
              .split("\n")
              .map((l, i) => `${String(i + 1).padStart(3)}| ${l}`)
              .join("\n");
            return { content: text(r.script ? `r${r.rev} script:\n${numbered}` : `r${r.rev} is empty.`), details: undefined };
          }
          case "params":
            return {
              content: text(
                r.params.length
                  ? r.params.map((p) => `${p.name} = ${p.value}${p.unit ?? ""} [${p.min ?? "?"}..${p.max ?? "?"}${p.step ? `, step ${p.step}` : ""}]${p.description ? ` — ${p.description}` : ""}`).join("\n")
                  : "No declared parameters.",
              ),
              details: undefined,
            };
          case "history": {
            const all = await host.store.listRevisions(host.projectId);
            return {
              content: text(all.slice(0, 30).map((x) => `r${x.rev} ← r${x.parent ?? "-"} ${x.source}: ${x.note}`).join("\n")),
              details: undefined,
            };
          }
          case "summary":
            if (!r.script) return { content: text(`r${r.rev} is empty.`), details: undefined };
            return {
              content: text(
                [
                  `r${r.rev}: ${r.note}`,
                  `parts: ${r.parts.map((p) => `${p.name} [${p.bbox_mm.min.join(",")}]→[${p.bbox_mm.max.join(",")}] vol ${(p.volume_mm3 / 1000).toFixed(2)}cm³${p.watertight ? "" : " NOT watertight"}`).join("; ")}`,
                  `bbox ${r.stats.bbox_mm.join(" × ")} mm`,
                  formatAcceptance(r.acceptance),
                  r.observation ?? "",
                ].join("\n"),
              ),
              details: undefined,
            };
          case "lint":
            return {
              content: text((r.lint ?? []).map((l) => `${l.severity}${l.part ? ` [${l.part}]` : ""}: ${l.message}`).join("\n") || "No lint findings."),
              details: undefined,
            };
          default: {
            if (!r.script) throw new Error("the model is empty");
            const q = await host.worker.query(
              { script: r.script, overrides: r.overrides, what: params.what as string, part: params.part, z: params.z, a: params.a, b: params.b },
              signal,
            );
            if (!q.ok) throw new Error(`${q.kind}: ${q.error}`);
            return { content: text(q.text || JSON.stringify(q.data)), details: undefined };
          }
        }
      },
    });

    pi.registerTool({
      name: "model_view",
      label: "Render view",
      description: "Render the model to an image to visually check shape or print issues. overlay=dfm paints print-check problems. Costs context: use sparingly.",
      promptSnippet: "Render an image of the model (optionally with DFM overlay)",
      parameters: Type.Object({
        view: StringEnum(["iso", "front", "back", "left", "right", "top", "quad"] as const),
        part: Type.Optional(Type.String()),
        overlay: Type.Optional(StringEnum(["dfm"] as const)),
        size: Type.Optional(Type.Integer({ minimum: 128, maximum: 768 })),
        rev: Type.Optional(Type.Integer({ minimum: 0 })),
      }),
      async execute(_id, params, signal) {
        const m = await meta();
        const rev = params.rev ?? host.head().rev;
        const r = await host.store.getRevision(host.projectId, rev);
        if (!r?.script) throw new Error(`revision r${rev} has no model`);
        const res = await host.worker.render(
          {
            script: r.script,
            overrides: r.overrides,
            view: params.view as RenderView,
            part: params.part,
            size: params.size ?? 512,
            overlay: params.overlay as "dfm" | undefined,
            printer: params.overlay ? m.printer : undefined,
            material: params.overlay ? m.material : undefined,
          },
          signal,
        );
        if (!res.ok) throw new Error(`${res.kind}: ${res.error}`);
        const key = await host.store.putRender(host.projectId, Buffer.from(res.data_base64, "base64"));
        return {
          content: [
            { type: "image" as const, data: res.data_base64, mimeType: res.mime || "image/png" },
            { type: "text" as const, text: `r${rev} ${params.view} view${params.part ? ` of ${params.part}` : ""}${params.overlay ? " with DFM overlay" : ""}.` },
          ],
          details: { image_key: key, rev },
        };
      },
    });

    pi.registerTool({
      name: "print_check",
      label: "Print check",
      description:
        "Run forma-print DFM checks (watertight, wall thickness, overhangs, bridges, floating islands, bed adhesion, clearance, build volume) for a printer and material. Defaults to the project's printer/material and the current revision.",
      promptSnippet: "Check printability on the chosen printer/material",
      promptGuidelines: ["Run print_check after structural changes before declaring a part ready to print."],
      parameters: Type.Object({
        printer: Type.Optional(Type.String()),
        material: Type.Optional(Type.String()),
        orient: Type.Optional(Type.Boolean({ description: "auto-orient before checking" })),
        rev: Type.Optional(Type.Integer({ minimum: 0 })),
      }),
      async execute(_id, params, signal) {
        const rev = params.rev ?? host.head().rev;
        const res = await host.modeler.printCheck(host.projectId, rev, { ...params, signal });
        if (!res.ok) throw new Error(`${res.error.kind}: ${res.error.error}`);
        const rep = res.report;
        const top = rep.issues
          .slice(0, 6)
          .map(
            (i) =>
              `- [${i.severity}] ${i.check}${i.part ? ` (${i.part})` : ""}: ${i.title}${i.location_mm ? ` @ (${i.location_mm.x.toFixed(1)}, ${i.location_mm.y.toFixed(1)}, ${i.location_mm.z.toFixed(1)}) mm` : ""}`,
          )
          .join("\n");
        const s = rep.stats ?? {};
        return {
          content: text(
            `r${rev} on ${rep.printer}/${rep.material}: ${rep.status.toUpperCase()}, ${rep.issues.length} issue(s).\n${top}${
              rep.issues.length > 6 ? `\n…and ${rep.issues.length - 6} more` : ""
            }${s.grams !== undefined ? `\n≈${s.grams} g` : ""}${s.print_minutes !== undefined ? `, ≈${s.print_minutes} min` : ""}`,
          ),
          structuredContent: json({ rev, status: rep.status, printable: res.printable, issues: rep.issues.length }),
          details: { rev, heatmap: !!rep.heatmap_url },
        };
      },
    });

    pi.registerTool({
      name: "model_try",
      label: "Try variants",
      description:
        "Evaluate up to 8 parameter variants of the current script WITHOUT committing anything, and compare their sizes, volume and acceptance. Use it to explore before picking one to commit with params_set.",
      promptSnippet: "Batch-evaluate parameter variants without committing",
      promptGuidelines: ["Use model_try to compare several parameter values at once instead of calling params_set repeatedly."],
      parameters: Type.Object({
        variants: Type.Array(
          Type.Object({ label: Type.Optional(Type.String()), overrides: Type.Record(Type.String(), Type.Number()) }),
          { minItems: 1, maxItems: 8 },
        ),
      }),
      async execute(_id, params, signal) {
        const head = host.head();
        if (!head.script) throw new Error("the model is empty");
        const m = await meta();
        const results = await Promise.all(
          params.variants.map(async (v, i) => {
            const label = v.label ?? `#${i + 1}`;
            const out = await host.modeler.evaluate(m, head.script, { ...head.overrides, ...v.overrides }, { signal });
            if (!out.ok) return { label, ok: false as const, error: out.error.error };
            return {
              label,
              ok: true as const,
              bbox_mm: out.ev.bbox_mm.size,
              volume_cm3: +(out.ev.volume_mm3 / 1000).toFixed(2),
              failing: out.acceptance.filter((a) => !a.pass).map((a) => a.id),
              locked_violations: out.locked_failures.map((a) => a.id),
            };
          }),
        );
        const lines = results.map((r) =>
          r.ok
            ? `${r.label}: bbox ${r.bbox_mm.map((x) => +x.toFixed(2)).join("×")} mm, ${r.volume_cm3} cm³, ${
                r.failing.length ? `failing ${r.failing.join(",")}` : "acceptance ok"
              }${r.locked_violations.length ? ` (LOCKED violated: ${r.locked_violations.join(",")})` : ""}`
            : `${r.label}: error ${r.error}`,
        );
        return { content: text(`Nothing committed.\n${lines.join("\n")}`), structuredContent: json({ variants: results }), details: undefined };
      },
    });

    pi.registerTool({
      name: "spec_propose",
      label: "Propose spec change",
      description:
        "Ask the user to change the requirement card (purpose, key dimensions incl. locks, mating parts, loads, constraints, notes). The user accepts or rejects it in the UI; this call waits for the answer. Lists are upserted by id; ids in remove are deleted.",
      promptSnippet: "Propose a change to the user's requirement card",
      promptGuidelines: [
        "Use spec_propose to record key dimensions the user states (e.g. 'fits an 80 mm fan') so they become measurable, and whenever a request conflicts with a locked dimension.",
      ],
      parameters: Type.Object({
        reason: Type.String({ description: "One sentence for the user" }),
        patch: Type.Object({
          purpose: Type.Optional(Type.String()),
          loads: Type.Optional(Type.String()),
          notes: Type.Optional(Type.String()),
          dimensions: Type.Optional(
            Type.Array(
              Type.Object({
                id: Type.String(),
                label: Type.Optional(Type.String()),
                target_mm: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
                tol_mm: Type.Optional(Type.Number({ minimum: 0 })),
                locked: Type.Optional(Type.Boolean()),
                measure: Type.Optional(
                  Type.Object({
                    kind: StringEnum(["size"] as const),
                    part: Type.Optional(Type.String()),
                    axis: StringEnum(["x", "y", "z"] as const),
                  }),
                ),
              }),
            ),
          ),
          mating: Type.Optional(Type.Array(Type.Object({ id: Type.String(), label: Type.String(), description: Type.String() }))),
          constraints: Type.Optional(
            Type.Object({
              fit_build_volume: Type.Optional(Type.Boolean()),
              watertight: Type.Optional(Type.Boolean()),
              min_wall_mm: Type.Optional(Type.Number({ minimum: 0 })),
            }),
          ),
          remove: Type.Optional(Type.Array(Type.String())),
        }),
      }),
      async execute(_id, params, signal) {
        const proposal = await host.createProposal({ reason: params.reason, patch: params.patch as SpecPatchWithRemove });
        const status = await host.waitForProposal(proposal.id, signal);
        const msg =
          status === "accepted"
            ? `The user ACCEPTED proposal ${proposal.id}; the requirement card is updated.`
            : status === "rejected"
              ? `The user REJECTED proposal ${proposal.id}; keep the current requirement card.`
              : `No answer yet on proposal ${proposal.id}; continue with the current requirement card and mention the pending proposal.`;
        return { content: text(msg), details: { proposal_id: proposal.id, status } };
      },
    });
  };
}
